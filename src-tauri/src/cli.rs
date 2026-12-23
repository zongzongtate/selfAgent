use crate::types::{
    AgentKind, AgyCliStatus, AgyStreamEvent, ClientSurface, IncomingRadarEvent, RadarConfidence,
    RadarSource,
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::Mutex;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyStartOptions {
    pub session_key: String,
    pub prompt: String,
    pub cwd: String,
    pub mode: Option<String>,
    pub conversation_id: Option<String>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexQuickRunOptions {
    pub session_key: String,
    pub prompt: String,
    pub cwd: String,
    pub title: Option<String>,
}

struct ActiveRunHandle {
    generation: u64,
    agent: AgentKind,
    conversation_id: String,
    title: String,
    cwd: String,
    kill_tx: Option<tokio::sync::oneshot::Sender<()>>,
}

pub struct AgyCliService {
    runs: Arc<Mutex<HashMap<String, ActiveRunHandle>>>,
    gen_seq: AtomicU64,
    cached_status: Arc<Mutex<Option<(i64, AgyCliStatus)>>>,
}

fn is_allowed_binary(p: &str, allowed: &[&str]) -> bool {
    let trimmed = p.trim();
    if trimmed.is_empty() || trimmed.contains(['\r', '\n', '\0']) {
        return false;
    }
    let path = Path::new(trimmed);
    let Some(base) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = base.to_lowercase();
    if !allowed.iter().any(|a| *a == lower) {
        return false;
    }
    if trimmed.eq_ignore_ascii_case(base) {
        return true;
    }
    path.is_file()
}

async fn exec_version(exe: &str) -> Option<String> {
    let mut cmd = tokio::process::Command::new(exe);
    cmd.arg("--version")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = tokio::time::timeout(std::time::Duration::from_secs(4), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let err = String::from_utf8_lossy(&out.stderr);
    let line = text
        .lines()
        .next()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| err.lines().next())?;
    Some(line.trim().to_string())
}

async fn where_exe(name: &str) -> Option<String> {
    let mut cmd = tokio::process::Command::new("where.exe");
    cmd.arg(name).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = tokio::time::timeout(std::time::Duration::from_secs(3), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let line = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()?
        .trim()
        .to_string();
    if Path::new(&line).is_file() {
        Some(line)
    } else {
        None
    }
}

pub fn parse_stream_line(line: &str, session_key: &str, now: i64) -> Option<AgyStreamEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let Ok(raw) = serde_json::from_str::<Value>(trimmed) else {
        return Some(AgyStreamEvent {
            session_key: session_key.to_string(),
            conversation_id: None,
            kind: "raw".into(),
            text: Some(trimmed.to_string()),
            tool_name: None,
            status: None,
            raw: Some(Value::String(trimmed.to_string())),
            timestamp: now,
        });
    };

    let kind = raw
        .get("event")
        .or_else(|| raw.get("type"))
        .or_else(|| raw.get("kind"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();

    let sub = raw
        .get(&kind)
        .or_else(|| raw.get("item"))
        .or_else(|| raw.get("data"))
        .or_else(|| raw.get("payload"));

    let pick_str = |keys: &[&str]| -> Option<String> {
        for &k in keys {
            if let Some(s) = sub.and_then(|o| o.get(k)).and_then(|v| v.as_str()) {
                if !s.is_empty() {
                    return Some(s.to_string());
                }
            }
            if let Some(s) = raw.get(k).and_then(|v| v.as_str()) {
                if !s.is_empty() {
                    return Some(s.to_string());
                }
            }
        }
        None
    };

    let conv_id = pick_str(&[
        "conversation_id",
        "conversationId",
        "session_id",
        "sessionId",
        "thread_id",
        "threadId",
    ]);
    let tool_name = pick_str(&["tool_name", "toolName", "tool"]);
    let text = pick_str(&[
        "text_delta",
        "textDelta",
        "delta",
        "text",
        "response",
        "thought",
        "output",
        "aggregated_output",
        "error",
        "reason",
    ]);
    let status_norm = pick_str(&["status", "state", "subtype"]).map(|s| match s.to_uppercase().as_str() {
        "SUCCESS" | "COMPLETED" | "OK" => "SUCCESS".to_string(),
        "ERROR" | "FAILED" | "FAILURE" | "PERMISSION_DENIED" => "ERROR".to_string(),
        "WAITING" | "WAITING_FOR_PERMISSION" | "PERMISSION_REQUIRED" => "WAITING".to_string(),
        "CANCELED" | "CANCELLED" => "CANCELED".to_string(),
        "RUNNING" | "ACTIVE" | "IN_PROGRESS" => "RUNNING".to_string(),
        other => other.to_string(),
    });

    let (ev_kind, ev_status) = match kind.as_str() {
        "init" | "thread.started" | "session_start" => ("init", None),
        "turn.started" => ("status", Some("RUNNING".to_string())),
        "turn.completed" => ("result", Some("SUCCESS".to_string())),
        "turn.failed" | "error" => ("error", Some("ERROR".to_string())),
        "result" => ("result", status_norm.or_else(|| Some("SUCCESS".to_string()))),
        "permission_request" => ("status", Some("WAITING".to_string())),
        "delta" | "text" | "message" | "content_block_delta" => ("delta", None),
        "thought" | "thinking" | "reasoning" => ("thought", None),
        "tool_use" | "tool_call" => ("tool_call", None),
        "tool_result" => ("tool_result", None),
        "step_update" | "item.started" | "item.updated" | "item.completed" => {
            let step = pick_str(&["step_type", "stepType", "type"])
                .unwrap_or_default()
                .to_lowercase();
            if step == "thought" || step == "thinking" || step == "reasoning" {
                ("thought", None)
            } else if step == "agent_response" || step == "agent_message" {
                if text.is_some() { ("delta", None) } else { ("status", status_norm) }
            } else if step.starts_with("tool") || tool_name.is_some() {
                if kind == "item.completed" || step == "tool_result" {
                    ("tool_result", None)
                } else {
                    ("tool_call", None)
                }
            } else if text.is_some() {
                ("delta", None)
            } else {
                ("status", status_norm)
            }
        }
        _ => ("raw", status_norm),
    };

    Some(AgyStreamEvent {
        session_key: session_key.to_string(),
        conversation_id: conv_id,
        kind: ev_kind.into(),
        text,
        tool_name,
        status: ev_status,
        raw: Some(raw),
        timestamp: now,
    })
}

impl AgyCliService {
    pub fn new() -> Self {
        Self {
            runs: Arc::new(Mutex::new(HashMap::new())),
            gen_seq: AtomicU64::new(0),
            cached_status: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn resolve_agy_exe(&self, configured: &str) -> Option<String> {
        let allowed = &["agy.exe", "agy"];
        if is_allowed_binary(configured, allowed) && Path::new(configured).is_file() {
            return Some(configured.to_string());
        }
        if let Some(local) = dirs::data_local_dir() {
            let p = local.join("agy").join("bin").join("agy.exe");
            if p.is_file() {
                return Some(p.to_string_lossy().to_string());
            }
        }
        where_exe("agy.exe").await
    }

    pub async fn resolve_codex_exe(&self, configured: &str) -> Option<String> {
        let allowed = &["codex.exe", "codex"];
        if configured != "codex" && is_allowed_binary(configured, allowed) && Path::new(configured).is_file() {
            return Some(configured.to_string());
        }
        if let Some(local) = dirs::data_local_dir() {
            let base = local.join("OpenAI").join("Codex").join("bin");
            if let Ok(entries) = std::fs::read_dir(&base) {
                for e in entries.flatten() {
                    let p = e.path().join("codex.exe");
                    if p.is_file() {
                        return Some(p.to_string_lossy().to_string());
                    }
                }
            }
        }
        where_exe("codex.exe").await
    }

    pub async fn get_cli_status(
        &self,
        agy_cfg: &str,
        codex_cfg: &str,
        force: bool,
    ) -> AgyCliStatus {
        let now = chrono::Utc::now().timestamp_millis();
        if !force {
            if let Some((at, ref val)) = *self.cached_status.lock().await {
                if now - at < 15_000 {
                    return val.clone();
                }
            }
        }

        let (agy_path, codex_path) = tokio::join!(
            self.resolve_agy_exe(agy_cfg),
            self.resolve_codex_exe(codex_cfg)
        );
        let (agy_ver, codex_ver) = tokio::join!(
            async {
                if let Some(ref p) = agy_path {
                    exec_version(p).await
                } else {
                    None
                }
            },
            async {
                if let Some(ref p) = codex_path {
                    exec_version(p).await
                } else {
                    None
                }
            }
        );

        let status = AgyCliStatus {
            installed: agy_path.is_some(),
            path: agy_path,
            version: agy_ver,
            codex_installed: codex_path.is_some(),
            codex_path,
            codex_version: codex_ver,
        };
        *self.cached_status.lock().await = Some((now, status.clone()));
        status
    }

    pub async fn start_agy_run<FS, FR, FK>(
        &self,
        configured_path: &str,
        opts: AgyStartOptions,
        on_stream: Arc<FS>,
        on_radar: Arc<FR>,
        on_rekey: Arc<FK>,
    ) -> Value
    where
        FS: Fn(AgyStreamEvent) + Send + Sync + 'static + ?Sized,
        FR: Fn(IncomingRadarEvent) + Send + Sync + 'static + ?Sized,
        FK: Fn(AgentKind, String, String) + Send + Sync + 'static + ?Sized,
    {
        let Some(exe) = self.resolve_agy_exe(configured_path).await else {
            let msg = "未检测到合法的 agy CLI，请先安装 agy.exe";
            on_stream(AgyStreamEvent {
                session_key: opts.session_key,
                conversation_id: None,
                kind: "error".into(),
                text: Some(msg.into()),
                tool_name: None,
                status: Some("ERROR".into()),
                raw: None,
                timestamp: chrono::Utc::now().timestamp_millis(),
            });
            return serde_json::json!({ "ok": false, "error": msg });
        };

        let cwd_path = PathBuf::from(&opts.cwd);
        if !cwd_path.is_dir() {
            return serde_json::json!({ "ok": false, "error": format!("工作目录不存在: {}", opts.cwd) });
        }

        self.cancel_run(&opts.session_key, &on_stream, &on_radar).await;

        let mut args = vec![
            "--input-format".to_string(),
            "stream-json".to_string(),
            "--output-format".to_string(),
            "stream-json".to_string(),
        ];
        if let Some(ref mode) = opts.mode {
            if mode != "default" && !mode.is_empty() {
                args.push("--mode".into());
                args.push(mode.clone());
            }
        }
        if let Some(ref cid) = opts.conversation_id {
            if !cid.is_empty() {
                args.push("--conversation".into());
                args.push(cid.clone());
            }
        }

        let stdin_payload = format!(
            "{}\n",
            serde_json::json!({ "event": "user", "message": { "content": opts.prompt } })
        );
        self.spawn_managed_cli(
            AgentKind::Agy,
            exe,
            args,
            cwd_path,
            opts.session_key,
            opts.conversation_id,
            opts.title,
            stdin_payload,
            on_stream,
            on_radar,
            on_rekey,
        )
        .await
    }

    pub async fn start_codex_run<FS, FR, FK>(
        &self,
        configured_path: &str,
        opts: CodexQuickRunOptions,
        on_stream: Arc<FS>,
        on_radar: Arc<FR>,
        on_rekey: Arc<FK>,
    ) -> Value
    where
        FS: Fn(AgyStreamEvent) + Send + Sync + 'static + ?Sized,
        FR: Fn(IncomingRadarEvent) + Send + Sync + 'static + ?Sized,
        FK: Fn(AgentKind, String, String) + Send + Sync + 'static + ?Sized,
    {
        let Some(exe) = self.resolve_codex_exe(configured_path).await else {
            return serde_json::json!({ "ok": false, "error": "未检测到合法的 codex.exe" });
        };
        let cwd_path = PathBuf::from(&opts.cwd);
        if !cwd_path.is_dir() {
            return serde_json::json!({ "ok": false, "error": format!("工作目录不存在: {}", opts.cwd) });
        }

        self.cancel_run(&opts.session_key, &on_stream, &on_radar).await;

        let args = vec![
            "exec".into(),
            "--json".into(),
            "--ephemeral".into(),
            "--skip-git-repo-check".into(),
            "-C".into(),
            opts.cwd.clone(),
            "-".into(),
        ];

        self.spawn_managed_cli(
            AgentKind::Codex,
            exe,
            args,
            cwd_path,
            opts.session_key,
            None,
            opts.title,
            opts.prompt,
            on_stream,
            on_radar,
            on_rekey,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn spawn_managed_cli<FS, FR, FK>(
        &self,
        agent: AgentKind,
        exe: String,
        args: Vec<String>,
        cwd_path: PathBuf,
        session_key: String,
        initial_conv_id: Option<String>,
        title_opt: Option<String>,
        stdin_text: String,
        on_stream: Arc<FS>,
        on_radar: Arc<FR>,
        on_rekey: Arc<FK>,
    ) -> Value
    where
        FS: Fn(AgyStreamEvent) + Send + Sync + 'static + ?Sized,
        FR: Fn(IncomingRadarEvent) + Send + Sync + 'static + ?Sized,
        FK: Fn(AgentKind, String, String) + Send + Sync + 'static + ?Sized,
    {
        let mut cmd = tokio::process::Command::new(&exe);
        cmd.args(&args)
            .current_dir(&cwd_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return serde_json::json!({ "ok": false, "error": e.to_string() }),
        };

        let generation = self.gen_seq.fetch_add(1, Ordering::Relaxed) + 1;
        let cwd_str = cwd_path.to_string_lossy().to_string();
        let project = cwd_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "project".into());
        let prefix = if agent == AgentKind::Agy { "AGY" } else { "Codex" };
        let title = title_opt.unwrap_or_else(|| format!("{prefix} · {project}"));
        let conv_id = initial_conv_id.unwrap_or_else(|| {
            format!(
                "{}-managed-{}-{}",
                if agent == AgentKind::Agy { "agy" } else { "codex" },
                session_key,
                generation
            )
        });

        let (kill_tx, mut kill_rx) = tokio::sync::oneshot::channel::<()>();
        {
            let mut map = self.runs.lock().await;
            map.insert(
                session_key.clone(),
                ActiveRunHandle {
                    generation,
                    agent: agent.clone(),
                    conversation_id: conv_id.clone(),
                    title: title.clone(),
                    cwd: cwd_str.clone(),
                    kill_tx: Some(kill_tx),
                },
            );
        }

        on_radar(IncomingRadarEvent {
            agent: agent.clone(),
            source: RadarSource::Managed,
            event_type: "turn_start".into(),
            conversation_id: conv_id.clone(),
            turn_id: None,
            client_surface: Some(ClientSurface::Managed),
            model: None,
            model_label: None,
            reasoning_effort: None,
            context_remaining_percent: None,
            title: Some(title.clone()),
            cwd: Some(cwd_str.clone()),
            tool_name: None,
            file_path: None,
            termination_reason: None,
            fully_idle: None,
            confidence: Some(RadarConfidence::High),
            timestamp: Some(chrono::Utc::now().timestamp_millis()),
        });

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(stdin_text.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }

        let runs_ref = Arc::clone(&self.runs);
        tokio::spawn(async move {
            let mut cur_conv_id = conv_id;
            let mut terminal_seen = false;
            let mut last_status: Option<String> = None;
            let stdout = child.stdout.take();
            let mut lines = stdout.map(|s| BufReader::new(s).lines());

            let canceled = loop {
                tokio::select! {
                    _ = &mut kill_rx => {
                        let _ = child.kill().await;
                        break true;
                    }
                    next_line = async {
                        match lines.as_mut() {
                            Some(l) => l.next_line().await,
                            None => Ok(None),
                        }
                    } => {
                        match next_line {
                            Ok(Some(line)) => {
                                let now = chrono::Utc::now().timestamp_millis();
                                if let Some(ev) = parse_stream_line(&line, &session_key, now) {
                                    if let Some(ref real_id) = ev.conversation_id {
                                        if real_id != &cur_conv_id {
                                            let old = cur_conv_id.clone();
                                            cur_conv_id = real_id.clone();
                                            on_rekey(agent.clone(), old, real_id.clone());
                                        }
                                    }
                                    if ev.kind == "result" || ev.kind == "error" {
                                        terminal_seen = true;
                                        last_status = ev.status.clone();
                                    }
                                    if ev.kind == "tool_call" {
                                        on_radar(IncomingRadarEvent {
                                            agent: agent.clone(),
                                            source: RadarSource::Managed,
                                            event_type: "tool_start".into(),
                                            conversation_id: cur_conv_id.clone(),
                                            turn_id: None,
                                            client_surface: Some(ClientSurface::Managed),
                                            model: None,
                                            model_label: None,
                                            reasoning_effort: None,
                                            context_remaining_percent: None,
                                            title: Some(title.clone()),
                                            cwd: Some(cwd_str.clone()),
                                            tool_name: ev.tool_name.clone(),
                                            file_path: None,
                                            termination_reason: None,
                                            fully_idle: None,
                                            confidence: Some(RadarConfidence::High),
                                            timestamp: Some(now),
                                        });
                                    }
                                    on_stream(ev);
                                }
                            }
                            _ => break false,
                        }
                    }
                }
            };

            let exit_ok = child.wait().await.map(|s| s.success()).unwrap_or(false);
            {
                let mut map = runs_ref.lock().await;
                if map.get(&session_key).map(|h| h.generation) == Some(generation) {
                    map.remove(&session_key);
                }
            }

            if canceled {
                return;
            }

            let now = chrono::Utc::now().timestamp_millis();
            let succeeded = exit_ok && last_status.as_deref() != Some("ERROR");
            if !terminal_seen {
                on_stream(AgyStreamEvent {
                    session_key: session_key.clone(),
                    conversation_id: Some(cur_conv_id.clone()),
                    kind: if succeeded { "result" } else { "error" }.into(),
                    text: Some(if succeeded { "已完成" } else { "执行失败" }.into()),
                    tool_name: None,
                    status: Some(if succeeded { "SUCCESS" } else { "ERROR" }.into()),
                    raw: None,
                    timestamp: now,
                });
            }

            on_radar(IncomingRadarEvent {
                agent,
                source: RadarSource::Managed,
                event_type: if succeeded { "turn_complete" } else { "turn_error" }.into(),
                conversation_id: cur_conv_id,
                turn_id: None,
                client_surface: Some(ClientSurface::Managed),
                model: None,
                model_label: None,
                reasoning_effort: None,
                context_remaining_percent: None,
                title: Some(title),
                cwd: Some(cwd_str),
                tool_name: None,
                file_path: None,
                termination_reason: Some(if succeeded { "success" } else { "error" }.into()),
                fully_idle: Some(true),
                confidence: Some(RadarConfidence::High),
                timestamp: Some(now),
            });
        });

        serde_json::json!({ "ok": true })
    }

    pub async fn cancel_run<FS, FR>(
        &self,
        session_key: &str,
        on_stream: &Arc<FS>,
        on_radar: &Arc<FR>,
    ) -> bool
    where
        FS: Fn(AgyStreamEvent) + Send + Sync + 'static + ?Sized,
        FR: Fn(IncomingRadarEvent) + Send + Sync + 'static + ?Sized,
    {
        let removed = { self.runs.lock().await.remove(session_key) };
        let Some(mut handle) = removed else {
            return false;
        };
        if let Some(tx) = handle.kill_tx.take() {
            let _ = tx.send(());
        }
        let now = chrono::Utc::now().timestamp_millis();
        on_stream(AgyStreamEvent {
            session_key: session_key.to_string(),
            conversation_id: Some(handle.conversation_id.clone()),
            kind: "result".into(),
            text: Some("已取消".into()),
            tool_name: None,
            status: Some("CANCELED".into()),
            raw: None,
            timestamp: now,
        });
        on_radar(IncomingRadarEvent {
            agent: handle.agent,
            source: RadarSource::Managed,
            event_type: "turn_cancel".into(),
            conversation_id: handle.conversation_id,
            turn_id: None,
            client_surface: Some(ClientSurface::Managed),
            model: None,
            model_label: None,
            reasoning_effort: None,
            context_remaining_percent: None,
            title: Some(handle.title),
            cwd: Some(handle.cwd),
            tool_name: None,
            file_path: None,
            termination_reason: Some("canceled".into()),
            fully_idle: None,
            confidence: Some(RadarConfidence::High),
            timestamp: Some(now),
        });
        true
    }
}
