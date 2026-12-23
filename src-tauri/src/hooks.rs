use crate::types::HookStatusReport;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Instant;
use tokio::io::AsyncWriteExt;

const HOOK_MARKER: &str = "radar-forwarder.mjs";
const AGY_NAMED_HOOK_KEY: &str = "selftool-radar";
const EMBEDDED_FORWARDER: &str = include_str!("../../src/main/hooks/radar-forwarder.mjs");

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn quote_win_path(p: &str) -> String {
    format!("\"{}\"", p.replace('"', "\\\""))
}

fn resolve_node_exe() -> String {
    let default = r"C:\Program Files\nodejs\node.exe";
    if Path::new(default).is_file() {
        return default.to_string();
    }
    "node".to_string()
}

pub fn get_stable_forwarder_path() -> PathBuf {
    let base = dirs::data_local_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("AppData").join("Local")))
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("SelfTool").join("hooks").join(HOOK_MARKER)
}

pub struct HookManager {
    pub codex_hooks_path: PathBuf,
    pub codex_config_path: PathBuf,
    pub agy_hooks_path: PathBuf,
    pub pipe_name: String,
    pub forwarder_path: PathBuf,
}

impl HookManager {
    pub fn new(pipe_name: String) -> Self {
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        Self {
            codex_hooks_path: home.join(".codex").join("hooks.json"),
            codex_config_path: home.join(".codex").join("config.toml"),
            agy_hooks_path: home.join(".gemini").join("config").join("hooks.json"),
            pipe_name,
            forwarder_path: get_stable_forwarder_path(),
        }
    }

    pub fn ensure_forwarder_deployed(&self) -> Result<PathBuf, String> {
        if let Some(parent) = self.forwarder_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = self.forwarder_path.with_extension("mjs.tmp");
        fs::write(&tmp, EMBEDDED_FORWARDER).map_err(|e| e.to_string())?;
        let _ = fs::rename(&tmp, &self.forwarder_path).or_else(|_| {
            let _ = fs::remove_file(&self.forwarder_path);
            fs::rename(&tmp, &self.forwarder_path)
        });
        Ok(self.forwarder_path.clone())
    }

    fn build_command(&self, agent: &str, event_name: &str) -> String {
        let node = resolve_node_exe();
        format!(
            "{} {} --agent {} --event {} --pipe {}",
            quote_win_path(&node),
            quote_win_path(&self.forwarder_path.to_string_lossy()),
            agent,
            event_name,
            quote_win_path(&self.pipe_name)
        )
    }

    fn read_json_object_strict(&self, path: &Path) -> Result<(bool, Map<String, Value>), String> {
        if !path.exists() {
            return Ok((false, Map::new()));
        }
        let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
        let trimmed = raw.trim_start_matches('\u{feff}').trim();
        if trimmed.is_empty() {
            return Ok((true, Map::new()));
        }
        let parsed: Value = serde_json::from_str(trimmed)
            .map_err(|e| format!("现有配置文件 {} JSON 解析失败，已拒绝覆盖：{e}", path.display()))?;
        match parsed {
            Value::Object(map) => Ok((true, map)),
            _ => Err(format!("现有配置文件 {} 结构非法，已拒绝覆盖", path.display())),
        }
    }

    fn write_atomic_with_backup(&self, path: &Path, val: &Value, existed: bool) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if existed && path.exists() {
            let bak = PathBuf::from(format!("{}.selftool.bak", path.display()));
            let _ = fs::copy(path, bak);
        }
        let tmp = PathBuf::from(format!("{}.tmp", path.display()));
        let text = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
        fs::write(&tmp, text).map_err(|e| e.to_string())?;
        let _ = fs::rename(&tmp, path).or_else(|_| {
            let _ = fs::remove_file(path);
            fs::rename(&tmp, path)
        });
        Ok(())
    }

    fn strip_selftool_from_hooks_map(map: &Map<String, Value>) -> Map<String, Value> {
        let mut cleaned = Map::new();
        for (k, v) in map {
            let Some(arr) = v.as_array() else { continue };
            let mut kept_groups = Vec::new();
            for item in arr {
                let Some(obj) = item.as_object() else { continue };
                if obj
                    .get("command")
                    .and_then(|c| c.as_str())
                    .map(|c| c.contains(HOOK_MARKER))
                    .unwrap_or(false)
                {
                    continue;
                }
                if let Some(hooks) = obj.get("hooks").and_then(|h| h.as_array()) {
                    let kept_h: Vec<Value> = hooks
                        .iter()
                        .filter(|h| {
                            !h.get("command")
                                .and_then(|c| c.as_str())
                                .map(|c| c.contains(HOOK_MARKER))
                                .unwrap_or(false)
                        })
                        .cloned()
                        .collect();
                    if !kept_h.is_empty() {
                        let mut g = Map::new();
                        if let Some(m) = obj.get("matcher") {
                            g.insert("matcher".into(), m.clone());
                        }
                        g.insert("hooks".into(), Value::Array(kept_h));
                        kept_groups.push(Value::Object(g));
                    }
                    continue;
                }
                kept_groups.push(item.clone());
            }
            if !kept_groups.is_empty() {
                cleaned.insert(k.clone(), Value::Array(kept_groups));
            }
        }
        cleaned
    }

    pub fn install_codex_hooks(&self) -> Result<(), String> {
        self.ensure_forwarder_deployed()?;
        let (existed, raw) = self.read_json_object_strict(&self.codex_hooks_path)?;
        let existing_hooks = raw
            .get("hooks")
            .and_then(|h| h.as_object())
            .cloned()
            .unwrap_or_default();
        let mut hooks = Self::strip_selftool_from_hooks_map(&existing_hooks);

        let events: &[(&str, Option<&str>, u64)] = &[
            ("SessionStart", None, 5),
            ("UserPromptSubmit", None, 5),
            ("PostToolUse", Some(".*"), 5),
            ("PermissionRequest", Some(".*"), 5),
            ("Stop", None, 5),
            ("Interrupt", None, 3),
            ("SessionEnd", None, 3),
        ];

        for &(name, matcher, timeout) in events {
            let mut arr = hooks
                .get(name)
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut group = Map::new();
            if let Some(m) = matcher {
                group.insert("matcher".into(), json!(m));
            }
            group.insert(
                "hooks".into(),
                json!([{
                    "type": "command",
                    "command": self.build_command("codex", name),
                    "timeout": timeout
                }]),
            );
            arr.push(Value::Object(group));
            hooks.insert(name.into(), Value::Array(arr));
        }

        let mut out = Map::new();
        if let Some(desc) = raw.get("description").and_then(|d| d.as_str()) {
            out.insert("description".into(), json!(desc));
        }
        out.insert("hooks".into(), Value::Object(hooks));
        self.write_atomic_with_backup(&self.codex_hooks_path, &Value::Object(out), existed)
    }

    pub fn uninstall_codex_hooks(&self) -> Result<(), String> {
        if !self.codex_hooks_path.exists() {
            return Ok(());
        }
        let (existed, raw) = self.read_json_object_strict(&self.codex_hooks_path)?;
        let existing_hooks = raw
            .get("hooks")
            .and_then(|h| h.as_object())
            .cloned()
            .unwrap_or_default();
        let hooks = Self::strip_selftool_from_hooks_map(&existing_hooks);
        let mut out = Map::new();
        if let Some(desc) = raw.get("description").and_then(|d| d.as_str()) {
            out.insert("description".into(), json!(desc));
        }
        out.insert("hooks".into(), Value::Object(hooks));
        self.write_atomic_with_backup(&self.codex_hooks_path, &Value::Object(out), existed)
    }

    fn strip_legacy_agy(mut doc: Map<String, Value>) -> Map<String, Value> {
        doc.remove(AGY_NAMED_HOOK_KEY);
        if let Some(hooks_obj) = doc.get("hooks").and_then(|v| v.as_object()).cloned() {
            let cleaned = Self::strip_selftool_from_hooks_map(&hooks_obj);
            if cleaned.is_empty() {
                doc.remove("hooks");
            } else {
                doc.insert("hooks".into(), Value::Object(cleaned));
            }
        }
        doc
    }

    pub fn install_agy_hooks(&self) -> Result<(), String> {
        self.ensure_forwarder_deployed()?;
        let (existed, raw) = self.read_json_object_strict(&self.agy_hooks_path)?;
        let mut doc = Self::strip_legacy_agy(raw);
        doc.insert(
            AGY_NAMED_HOOK_KEY.into(),
            json!({
                "enabled": true,
                "SessionStart": [{ "type": "command", "command": self.build_command("agy", "SessionStart"), "timeout": 5 }],
                "PreInvocation": [{ "type": "command", "command": self.build_command("agy", "PreInvocation"), "timeout": 5 }],
                "PostToolUse": [{
                    "matcher": "*",
                    "hooks": [{ "type": "command", "command": self.build_command("agy", "PostToolUse"), "timeout": 5 }]
                }],
                "PostInvocation": [{ "type": "command", "command": self.build_command("agy", "PostInvocation"), "timeout": 5 }],
                "Stop": [{ "type": "command", "command": self.build_command("agy", "Stop"), "timeout": 5 }]
            }),
        );
        self.write_atomic_with_backup(&self.agy_hooks_path, &Value::Object(doc), existed)
    }

    pub fn uninstall_agy_hooks(&self) -> Result<(), String> {
        if !self.agy_hooks_path.exists() {
            return Ok(());
        }
        let (existed, raw) = self.read_json_object_strict(&self.agy_hooks_path)?;
        let doc = Self::strip_legacy_agy(raw);
        self.write_atomic_with_backup(&self.agy_hooks_path, &Value::Object(doc), existed)
    }

    fn is_installed(path: &Path) -> bool {
        fs::read_to_string(path)
            .map(|s| s.contains(HOOK_MARKER))
            .unwrap_or(false)
    }

    pub fn get_status(&self, pipe_stats: (bool, u64, Option<i64>)) -> HookStatusReport {
        let notify_preserved = fs::read_to_string(&self.codex_config_path)
            .map(|s| !s.contains(HOOK_MARKER))
            .unwrap_or(true);
        HookStatusReport {
            pipe_name: self.pipe_name.clone(),
            pipe_listening: pipe_stats.0,
            forwarder_path: self.forwarder_path.to_string_lossy().to_string(),
            codex_hooks_path: self.codex_hooks_path.to_string_lossy().to_string(),
            codex_installed: Self::is_installed(&self.codex_hooks_path),
            codex_notify_preserved: notify_preserved,
            agy_hooks_path: self.agy_hooks_path.to_string_lossy().to_string(),
            agy_installed: Self::is_installed(&self.agy_hooks_path),
            last_event_at: pipe_stats.2,
            events_received: pipe_stats.1,
        }
    }

    pub async fn run_smoke_test(
        &self,
        agent: &str,
        event_name: &str,
        payload: Value,
    ) -> Value {
        let start = Instant::now();
        if self.ensure_forwarder_deployed().is_err() {
            return json!({ "exitCode": -1, "stdout": "", "durationMs": 0 });
        }
        let node = resolve_node_exe();
        let mut cmd = tokio::process::Command::new(node);
        cmd.args([
            self.forwarder_path.to_string_lossy().as_ref(),
            "--agent",
            agent,
            "--event",
            event_name,
            "--pipe",
            &self.pipe_name,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let Ok(mut child) = cmd.spawn() else {
            return json!({ "exitCode": -1, "stdout": "", "durationMs": start.elapsed().as_millis() as u64 });
        };

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(payload.to_string().as_bytes()).await;
            let _ = stdin.shutdown().await;
        }

        match child.wait_with_output().await {
            Ok(out) => json!({
                "exitCode": out.status.code(),
                "stdout": String::from_utf8_lossy(&out.stdout).trim().to_string(),
                "durationMs": start.elapsed().as_millis() as u64
            }),
            Err(_) => json!({ "exitCode": -1, "stdout": "", "durationMs": start.elapsed().as_millis() as u64 }),
        }
    }
}
