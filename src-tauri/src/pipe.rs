use crate::types::{AgentKind, ClientSurface, IncomingRadarEvent, RadarConfidence, RadarSource};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, BufReader};

const ALLOWED_EVENTS: &[&str] = &[
    "session_start",
    "turn_start",
    "tool_start",
    "tool_end",
    "permission_request",
    "turn_complete",
    "turn_error",
    "turn_cancel",
    "heartbeat",
];

pub fn get_default_radar_pipe_name() -> String {
    let raw_user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "user".to_string());
    let clean: String = raw_user
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!(r"\\.\pipe\self-tool-radar-{clean}")
}

fn sanitize_reason(raw: Option<String>) -> Option<String> {
    let s = raw?.trim().to_lowercase();
    if s.is_empty() {
        return None;
    }
    let mut out = String::new();
    let mut prev_us = false;
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
            prev_us = false;
        } else if !prev_us {
            out.push('_');
            prev_us = true;
        }
        if out.len() >= 40 {
            break;
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

fn parse_pipe_line(line: &str) -> Option<IncomingRadarEvent> {
    if line.len() > 65_536 {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    let agent = match v.get("agent")?.as_str()? {
        "codex" => AgentKind::Codex,
        "agy" => AgentKind::Agy,
        _ => return None,
    };
    let conv_id = v.get("conversationId")?.as_str()?.trim();
    if conv_id.is_empty() || conv_id.len() > 160 {
        return None;
    }
    let event_type = v.get("eventType")?.as_str()?;
    if !ALLOWED_EVENTS.contains(&event_type) {
        return None;
    }

    let now = chrono::Utc::now().timestamp_millis();
    let ts = v
        .get("timestamp")
        .and_then(|x| x.as_i64())
        .filter(|&t| (t - now).abs() < 86_400_000)
        .unwrap_or(now);

    let client_surface = match v.get("clientSurface").and_then(|x| x.as_str()) {
        Some("desktop") => Some(ClientSurface::Desktop),
        Some("cli") => Some(ClientSurface::Cli),
        Some("ide") => Some(ClientSurface::Ide),
        Some("managed") => Some(ClientSurface::Managed),
        _ => None,
    };

    let str_cap = |key: &str, max: usize| -> Option<String> {
        let s = v.get(key)?.as_str()?.trim();
        if s.is_empty() {
            None
        } else {
            Some(s.chars().take(max).collect())
        }
    };

    let ctx_pct = v
        .get("contextRemainingPercent")
        .and_then(|x| x.as_u64())
        .map(|n| n.min(100) as u32);

    Some(IncomingRadarEvent {
        agent,
        source: RadarSource::Hook,
        event_type: event_type.to_string(),
        conversation_id: conv_id.to_string(),
        turn_id: str_cap("turnId", 64),
        client_surface,
        model: str_cap("model", 80),
        model_label: str_cap("modelLabel", 80),
        reasoning_effort: str_cap("reasoningEffort", 32).map(|s| s.to_lowercase()),
        context_remaining_percent: ctx_pct,
        title: str_cap("title", 120),
        cwd: str_cap("cwd", 300),
        tool_name: str_cap("toolName", 80),
        file_path: str_cap("filePath", 400),
        termination_reason: sanitize_reason(str_cap("terminationReason", 80)),
        fully_idle: v.get("fullyIdle").and_then(|x| x.as_bool()),
        confidence: Some(RadarConfidence::High),
        timestamp: Some(ts),
    })
}

pub struct PipeCollectorState {
    pub pipe_name: String,
    listening: AtomicBool,
    events_received: AtomicU64,
    last_event_at: AtomicI64,
}

impl PipeCollectorState {
    pub fn new(pipe_name: String) -> Arc<Self> {
        Arc::new(Self {
            pipe_name,
            listening: AtomicBool::new(false),
            events_received: AtomicU64::new(0),
            last_event_at: AtomicI64::new(0),
        })
    }

    pub fn stats(&self) -> (bool, u64, Option<i64>) {
        let last = self.last_event_at.load(Ordering::Relaxed);
        (
            self.listening.load(Ordering::Relaxed),
            self.events_received.load(Ordering::Relaxed),
            if last > 0 { Some(last) } else { None },
        )
    }
}

#[cfg(windows)]
pub fn spawn_named_pipe_server<F>(state: Arc<PipeCollectorState>, on_event: Arc<F>)
where
    F: Fn(IncomingRadarEvent) + Send + Sync + 'static,
{
    use tokio::net::windows::named_pipe::ServerOptions;

    tauri::async_runtime::spawn(async move {
        let mut first = true;
        loop {
            let server = match ServerOptions::new()
                .first_pipe_instance(first)
                .create(&state.pipe_name)
            {
                Ok(s) => {
                    first = false;
                    state.listening.store(true, Ordering::Relaxed);
                    s
                }
                Err(_) => {
                    first = false;
                    state.listening.store(false, Ordering::Relaxed);
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            };

            if server.connect().await.is_err() {
                continue;
            }

            let state_c = Arc::clone(&state);
            let cb_c = Arc::clone(&on_event);
            tokio::spawn(async move {
                let mut reader = BufReader::new(server);
                let mut line = String::new();
                while let Ok(n) =
                    tokio::time::timeout(std::time::Duration::from_secs(5), reader.read_line(&mut line))
                        .await
                        .unwrap_or(Ok(0))
                {
                    if n == 0 {
                        break;
                    }
                    let trimmed = line.trim();
                    if let Some(evt) = parse_pipe_line(trimmed) {
                        state_c.events_received.fetch_add(1, Ordering::Relaxed);
                        state_c
                            .last_event_at
                            .store(chrono::Utc::now().timestamp_millis(), Ordering::Relaxed);
                        cb_c(evt);
                    }
                    line.clear();
                    if line.capacity() > 65_536 {
                        line = String::new();
                    }
                }
            });
        }
    });
}

#[cfg(not(windows))]
pub fn spawn_named_pipe_server<F>(_state: Arc<PipeCollectorState>, _on_event: Arc<F>)
where
    F: Fn(IncomingRadarEvent) + Send + Sync + 'static,
{
}
