use crate::types::{AgentKind, ClientSurface, IncomingRadarEvent, RadarConfidence, RadarSource};
use crate::win32_hud::get_system_idle_seconds;
use chrono::{Duration, Local};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

const SCAN_WINDOW_MS: i64 = 10 * 60 * 1000;
const TAIL_BYTES: u64 = 64 * 1024;
const INTERVAL_ACTIVE_MS: u64 = 3000;
const INTERVAL_IDLE_MS: u64 = 7500;
const INTERVAL_AWAY_MS: u64 = 20000;

#[derive(Debug, Clone)]
struct TrackedRun {
    agent: AgentKind,
    conversation_id: String,
    file_path: PathBuf,
    client_surface: Option<ClientSurface>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    cwd: Option<String>,
    last_mtime_ms: i64,
    last_size: u64,
    running: bool,
}

struct AgyTail {
    running: bool,
    completed: bool,
    model: Option<String>,
    last_tool: Option<String>,
}

struct CodexTail {
    conversation_id: String,
    cwd: Option<String>,
    client_surface: Option<ClientSurface>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    running: bool,
    completed: bool,
    canceled: bool,
}

async fn read_head_and_tail(path: &Path, known_size: u64) -> Option<(String, Vec<String>)> {
    if known_size == 0 {
        return None;
    }
    let mut f = tokio::fs::File::open(path).await.ok()?;
    let head_len = known_size.min(2048) as usize;
    let mut head_buf = vec![0u8; head_len];
    let n_head = f.read(&mut head_buf).await.ok()?;
    head_buf.truncate(n_head);
    let head_line = String::from_utf8_lossy(&head_buf)
        .lines()
        .next()
        .unwrap_or("")
        .to_string();

    let tail_len = known_size.min(TAIL_BYTES);
    let offset = known_size.saturating_sub(tail_len);
    f.seek(std::io::SeekFrom::Start(offset)).await.ok()?;
    let mut tail_buf = vec![0u8; tail_len as usize];
    let n_tail = f.read(&mut tail_buf).await.ok()?;
    tail_buf.truncate(n_tail);
    let text = String::from_utf8_lossy(&tail_buf);
    let mut lines: Vec<String> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.to_string())
        .collect();
    if known_size > TAIL_BYTES && !lines.is_empty() {
        lines.remove(0);
    }
    Some((head_line, lines))
}

fn parse_agy_tail(lines: &[String]) -> Option<AgyTail> {
    let mut model: Option<String> = None;
    let mut last_tool: Option<String> = None;
    let mut last_valid: Option<(String, String, bool)> = None;

    for line in lines.iter().rev() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let Some(obj) = v.as_object() else { continue };

        if model.is_none() {
            if let Some(m) = obj.get("model").and_then(|x| x.as_str()) {
                let m = m.trim();
                if !m.is_empty() {
                    model = Some(m.chars().take(80).collect());
                }
            }
        }

        let tool_calls = obj
            .get("tool_calls")
            .and_then(|x| x.as_array())
            .map(|a| a.as_slice())
            .unwrap_or(&[]);
        if last_tool.is_none() && !tool_calls.is_empty() {
            if let Some(name) = tool_calls
                .last()
                .and_then(|tc| tc.get("name"))
                .and_then(|x| x.as_str())
            {
                let name = name.trim();
                if !name.is_empty() {
                    last_tool = Some(name.chars().take(80).collect());
                }
            }
        }

        if last_valid.is_none() {
            if let Some(t) = obj.get("type").and_then(|x| x.as_str()) {
                let status = obj
                    .get("status")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_uppercase();
                last_valid = Some((t.to_uppercase(), status, !tool_calls.is_empty()));
            }
        }

        if last_valid.is_some() && model.is_some() {
            break;
        }
    }

    let (kind, status, has_tools) = last_valid?;
    let is_terminal = kind == "PLANNER_RESPONSE" && status == "DONE" && !has_tools;
    let is_running = !is_terminal
        && (kind == "USER_INPUT"
            || kind == "GENERIC"
            || has_tools
            || (!status.is_empty() && status != "DONE"));

    Some(AgyTail {
        running: is_running,
        completed: is_terminal,
        model,
        last_tool,
    })
}

fn parse_codex_tail(head_line: &str, lines: &[String]) -> Option<CodexTail> {
    let mut conv_id: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut surface: Option<ClientSurface> = None;

    if head_line.contains("\"session_meta\"") {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(head_line) {
            if let Some(p) = v.get("payload") {
                conv_id = p
                    .get("id")
                    .and_then(|x| x.as_str())
                    .map(|s| s.chars().take(128).collect());
                cwd = p
                    .get("cwd")
                    .and_then(|x| x.as_str())
                    .map(|s| s.chars().take(300).collect());
                let orig = p
                    .get("originator")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let src = p
                    .get("source")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                if orig.contains("desktop") {
                    surface = Some(ClientSurface::Desktop);
                } else if orig.contains("cli") || orig.contains("exec") {
                    surface = Some(ClientSurface::Cli);
                } else if src == "vscode" {
                    surface = Some(ClientSurface::Desktop);
                }
            }
        }
    }

    let mut model: Option<String> = None;
    let mut effort: Option<String> = None;
    let mut lifecycle: Option<&'static str> = None;

    for line in lines.iter().rev() {
        if lifecycle.is_none() && line.contains("\"event_msg\"") {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(line) {
                match v
                    .get("payload")
                    .and_then(|p| p.get("type"))
                    .and_then(|t| t.as_str())
                {
                    Some("task_started") => lifecycle = Some("started"),
                    Some("task_complete") => lifecycle = Some("complete"),
                    Some("turn_aborted") => lifecycle = Some("aborted"),
                    _ => {}
                }
            }
        }
        if (model.is_none() || effort.is_none()) && line.contains("\"turn_context\"") {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(line) {
                if v.get("type").and_then(|x| x.as_str()) == Some("turn_context") {
                    if let Some(p) = v.get("payload") {
                        if model.is_none() {
                            model = p
                                .get("model")
                                .and_then(|x| x.as_str())
                                .map(|s| s.chars().take(80).collect());
                        }
                        if effort.is_none() {
                            let eff = p
                                .get("effort")
                                .and_then(|x| x.as_str())
                                .or_else(|| p.get("reasoning_effort").and_then(|x| x.as_str()))
                                .or_else(|| {
                                    p.get("collaboration_mode")
                                        .and_then(|c| c.get("settings"))
                                        .and_then(|s| s.get("reasoning_effort"))
                                        .and_then(|x| x.as_str())
                                });
                            effort = eff.map(|s| s.trim().to_lowercase().chars().take(32).collect());
                        }
                        if cwd.is_none() {
                            cwd = p
                                .get("cwd")
                                .and_then(|x| x.as_str())
                                .map(|s| s.chars().take(300).collect());
                        }
                    }
                }
            }
        }
        if lifecycle.is_some() && model.is_some() && effort.is_some() {
            break;
        }
    }

    Some(CodexTail {
        conversation_id: conv_id?,
        cwd,
        client_surface: surface,
        model,
        reasoning_effort: effort,
        running: lifecycle == Some("started"),
        completed: lifecycle == Some("complete"),
        canceled: lifecycle == Some("aborted"),
    })
}

fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn recent_codex_day_dirs(base: &Path) -> Vec<PathBuf> {
    let now = Local::now();
    [0i64, -1i64]
        .iter()
        .map(|&d| {
            let dt = now + Duration::days(d);
            base.join(dt.format("%Y").to_string())
                .join(dt.format("%m").to_string())
                .join(dt.format("%d").to_string())
        })
        .collect()
}

pub fn spawn_desktop_session_watcher<F>(on_event: Arc<F>)
where
    F: Fn(IncomingRadarEvent) + Send + Sync + 'static,
{
    tauri::async_runtime::spawn(async move {
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let gemini_dir = home.join(".gemini");
        let codex_sessions_dir = std::env::var("CODEX_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home.join(".codex"))
            .join("sessions");

        let mut tracked: HashMap<String, TrackedRun> = HashMap::new();
        let mut seen_unchanged: HashMap<PathBuf, (i64, u64)> = HashMap::new();
        let mut codex_index: (i64, Vec<PathBuf>) = (0, vec![]);

        loop {
            let now = chrono::Utc::now().timestamp_millis();

            // 1. Scan Antigravity Desktop / CLI / IDE brains
            for (sub, surface) in [
                ("antigravity", ClientSurface::Desktop),
                ("antigravity-cli", ClientSurface::Cli),
                ("antigravity-ide", ClientSurface::Ide),
            ] {
                let brain_dir = gemini_dir.join(sub).join("brain");
                let Ok(mut rd) = tokio::fs::read_dir(&brain_dir).await else {
                    continue;
                };
                while let Ok(Some(entry)) = rd.next_entry().await {
                    let Ok(ft) = entry.file_type().await else {
                        continue;
                    };
                    if !ft.is_dir() {
                        continue;
                    }
                    let conv_id = entry.file_name().to_string_lossy().to_string();
                    let key = format!("agy:{conv_id}");
                    let transcript = entry
                        .path()
                        .join(".system_generated")
                        .join("logs")
                        .join("transcript.jsonl");
                    let Ok(meta) = tokio::fs::metadata(&transcript).await else {
                        continue;
                    };
                    let mt = mtime_ms(&meta);
                    let sz = meta.len();
                    let age = now - mt;

                    let prev = tracked.get(&key).cloned();
                    if prev.is_none() && age > SCAN_WINDOW_MS {
                        continue;
                    }
                    if let Some(ref p) = prev {
                        if p.last_mtime_ms == mt && p.last_size == sz {
                            if p.running && age > SCAN_WINDOW_MS {
                                tracked.remove(&key);
                            }
                            continue;
                        }
                    } else if seen_unchanged.get(&transcript) == Some(&(mt, sz)) {
                        continue;
                    }

                    let Some((_, lines)) = read_head_and_tail(&transcript, sz).await else {
                        continue;
                    };
                    let Some(parsed) = parse_agy_tail(&lines) else {
                        continue;
                    };
                    seen_unchanged.insert(transcript.clone(), (mt, sz));

                    let short_id: String = conv_id.chars().take(8).collect();
                    let title = format!("AGY 对话 #{short_id}");

                    if parsed.running && age <= SCAN_WINDOW_MS {
                        let model = parsed.model.or_else(|| prev.as_ref().and_then(|p| p.model.clone()));
                        let was_running = prev.as_ref().map(|p| p.running).unwrap_or(false);
                        tracked.insert(
                            key,
                            TrackedRun {
                                agent: AgentKind::Agy,
                                conversation_id: conv_id.clone(),
                                file_path: transcript,
                                client_surface: Some(surface.clone()),
                                model: model.clone(),
                                reasoning_effort: None,
                                cwd: None,
                                last_mtime_ms: mt,
                                last_size: sz,
                                running: true,
                            },
                        );
                        on_event(IncomingRadarEvent {
                            agent: AgentKind::Agy,
                            source: RadarSource::Watcher,
                            event_type: if was_running { "heartbeat" } else { "turn_start" }.into(),
                            conversation_id: conv_id,
                            turn_id: None,
                            client_surface: Some(surface.clone()),
                            model,
                            model_label: None,
                            reasoning_effort: None,
                            context_remaining_percent: None,
                            title: Some(title),
                            cwd: None,
                            tool_name: parsed.last_tool,
                            file_path: None,
                            termination_reason: None,
                            fully_idle: None,
                            confidence: Some(RadarConfidence::High),
                            timestamp: Some(now),
                        });
                    } else if prev.as_ref().map(|p| p.running).unwrap_or(false) && parsed.completed {
                        tracked.remove(&key);
                        on_event(IncomingRadarEvent {
                            agent: AgentKind::Agy,
                            source: RadarSource::Watcher,
                            event_type: "turn_complete".into(),
                            conversation_id: conv_id,
                            turn_id: None,
                            client_surface: Some(surface.clone()),
                            model: parsed.model.or_else(|| prev.and_then(|p| p.model)),
                            model_label: None,
                            reasoning_effort: None,
                            context_remaining_percent: None,
                            title: Some(title),
                            cwd: None,
                            tool_name: None,
                            file_path: None,
                            termination_reason: Some("completed".into()),
                            fully_idle: Some(true),
                            confidence: Some(RadarConfidence::High),
                            timestamp: Some(now),
                        });
                    }
                }
            }

            // 2. Scan Codex Desktop / CLI sessions (full async refresh every 30s + today/yesterday + tracked)
            if now - codex_index.0 > 30_000 {
                let mut found = Vec::new();
                let mut stack = vec![(codex_sessions_dir.clone(), 0usize)];
                while let Some((dir, depth)) = stack.pop() {
                    if depth > 4 {
                        continue;
                    }
                    if let Ok(mut rd) = tokio::fs::read_dir(&dir).await {
                        while let Ok(Some(e)) = rd.next_entry().await {
                            let p = e.path();
                            if let Ok(ft) = e.file_type().await {
                                if ft.is_dir() {
                                    stack.push((p, depth + 1));
                                } else if ft.is_file()
                                    && p.extension().and_then(|s| s.to_str()) == Some("jsonl")
                                {
                                    found.push(p);
                                }
                            }
                        }
                    }
                }
                codex_index = (now, found);
            }

            let mut candidates: HashSet<PathBuf> = codex_index.1.iter().cloned().collect();
            for s in tracked.values() {
                if s.agent == AgentKind::Codex {
                    candidates.insert(s.file_path.clone());
                }
            }
            for day_dir in recent_codex_day_dirs(&codex_sessions_dir) {
                if let Ok(mut rd) = tokio::fs::read_dir(&day_dir).await {
                    while let Ok(Some(e)) = rd.next_entry().await {
                        let p = e.path();
                        if p.extension().and_then(|s| s.to_str()) == Some("jsonl") {
                            candidates.insert(p);
                        }
                    }
                }
            }

            let tracked_by_path: HashMap<PathBuf, TrackedRun> = tracked
                .values()
                .filter(|s| s.agent == AgentKind::Codex)
                .map(|s| (s.file_path.clone(), s.clone()))
                .collect();

            for path in candidates {
                let Ok(meta) = tokio::fs::metadata(&path).await else {
                    if let Some(lost) = tracked_by_path.get(&path) {
                        tracked.remove(&format!("codex:{}", lost.conversation_id));
                    }
                    continue;
                };
                let mt = mtime_ms(&meta);
                let sz = meta.len();
                let age = now - mt;
                let prev = tracked_by_path.get(&path).cloned();

                if prev.is_none() && age > SCAN_WINDOW_MS {
                    continue;
                }
                if let Some(ref p) = prev {
                    if p.last_mtime_ms == mt && p.last_size == sz {
                        if p.running && age > SCAN_WINDOW_MS {
                            tracked.remove(&format!("codex:{}", p.conversation_id));
                        }
                        continue;
                    }
                } else if seen_unchanged.get(&path) == Some(&(mt, sz)) {
                    continue;
                }

                let Some((head, lines)) = read_head_and_tail(&path, sz).await else {
                    continue;
                };
                let Some(parsed) = parse_codex_tail(&head, &lines) else {
                    continue;
                };
                seen_unchanged.insert(path.clone(), (mt, sz));

                let key = format!("codex:{}", parsed.conversation_id);
                let prev_run = tracked.get(&key).cloned();
                let cwd = parsed.cwd.or_else(|| prev_run.as_ref().and_then(|p| p.cwd.clone()));
                let project = cwd
                    .as_deref()
                    .and_then(|c| Path::new(c).file_name())
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| parsed.conversation_id.chars().take(8).collect());
                let title = format!("Codex · {project}");
                let model = parsed.model.or_else(|| prev_run.as_ref().and_then(|p| p.model.clone()));
                let effort = parsed
                    .reasoning_effort
                    .or_else(|| prev_run.as_ref().and_then(|p| p.reasoning_effort.clone()));
                let surface = parsed
                    .client_surface
                    .or_else(|| prev_run.as_ref().and_then(|p| p.client_surface.clone()));

                if parsed.running && age <= SCAN_WINDOW_MS {
                    let was_running = prev_run.as_ref().map(|p| p.running).unwrap_or(false);
                    tracked.insert(
                        key,
                        TrackedRun {
                            agent: AgentKind::Codex,
                            conversation_id: parsed.conversation_id.clone(),
                            file_path: path,
                            client_surface: surface.clone(),
                            model: model.clone(),
                            reasoning_effort: effort.clone(),
                            cwd: cwd.clone(),
                            last_mtime_ms: mt,
                            last_size: sz,
                            running: true,
                        },
                    );
                    on_event(IncomingRadarEvent {
                        agent: AgentKind::Codex,
                        source: RadarSource::Watcher,
                        event_type: if was_running { "heartbeat" } else { "turn_start" }.into(),
                        conversation_id: parsed.conversation_id,
                        turn_id: None,
                        client_surface: surface,
                        model,
                        model_label: None,
                        reasoning_effort: effort,
                        context_remaining_percent: None,
                        title: Some(title),
                        cwd,
                        tool_name: None,
                        file_path: None,
                        termination_reason: None,
                        fully_idle: None,
                        confidence: Some(RadarConfidence::High),
                        timestamp: Some(now),
                    });
                } else if prev_run.as_ref().map(|p| p.running).unwrap_or(false) && parsed.completed {
                    tracked.remove(&key);
                    on_event(IncomingRadarEvent {
                        agent: AgentKind::Codex,
                        source: RadarSource::Watcher,
                        event_type: "turn_complete".into(),
                        conversation_id: parsed.conversation_id,
                        turn_id: None,
                        client_surface: surface,
                        model,
                        model_label: None,
                        reasoning_effort: effort,
                        context_remaining_percent: None,
                        title: Some(title),
                        cwd,
                        tool_name: None,
                        file_path: None,
                        termination_reason: Some("completed".into()),
                        fully_idle: Some(true),
                        confidence: Some(RadarConfidence::High),
                        timestamp: Some(now),
                    });
                } else if prev_run.as_ref().map(|p| p.running).unwrap_or(false) && parsed.canceled {
                    tracked.remove(&key);
                    on_event(IncomingRadarEvent {
                        agent: AgentKind::Codex,
                        source: RadarSource::Watcher,
                        event_type: "turn_cancel".into(),
                        conversation_id: parsed.conversation_id,
                        turn_id: None,
                        client_surface: surface,
                        model,
                        model_label: None,
                        reasoning_effort: effort,
                        context_remaining_percent: None,
                        title: Some(title),
                        cwd,
                        tool_name: None,
                        file_path: None,
                        termination_reason: None,
                        fully_idle: None,
                        confidence: Some(RadarConfidence::High),
                        timestamp: Some(now),
                    });
                } else if prev_run.as_ref().map(|p| p.running).unwrap_or(false) && age > SCAN_WINDOW_MS {
                    tracked.remove(&key);
                }
            }

            if seen_unchanged.len() > 500 {
                seen_unchanged.clear();
            }

            let delay_ms = if get_system_idle_seconds() > 300 {
                INTERVAL_AWAY_MS
            } else if tracked.values().any(|s| s.running) {
                INTERVAL_ACTIVE_MS
            } else {
                INTERVAL_IDLE_MS
            };
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
        }
    });
}
