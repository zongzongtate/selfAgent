use crate::types::{
    ClipboardSnippet, GridLayoutItem, LanHubConfig, ProjectSnapshot, ShortcutsConfig,
    SshCommandPreset, SshHostProfile, TaskItem, ThemeTokens, WatchedProcessRule, WorkbenchSettings,
};
use base64::Engine;
use chrono::{Duration, Local};
use rusqlite::{params, Connection};
use serde::{de::DeserializeOwned, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

fn today_iso(offset_days: i64) -> String {
    (Local::now() + Duration::days(offset_days))
        .format("%Y-%m-%d")
        .to_string()
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn default_themes() -> Vec<ThemeTokens> {
    let make = |id: &str, name: &str, pairs: &[(&str, &str)]| ThemeTokens {
        id: id.to_string(),
        name: name.to_string(),
        vars: pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect(),
    };

    vec![
        make(
            "obsidian-amber",
            "暗夜琥珀 (高对比深色 · 推荐)",
            &[
                ("--bg-canvas", "#0d111a"),
                ("--bg-surface", "#141b29"),
                ("--bg-elevated", "#1c2538"),
                ("--bg-input", "#0f1624"),
                ("--bg-hover", "#26334d"),
                ("--border-subtle", "#2d3c59"),
                ("--border-strong", "#475e87"),
                ("--text-primary", "#f8fafc"),
                ("--text-secondary", "#d1dced"),
                ("--text-muted", "#9bb0cc"),
                ("--accent", "#fbbf24"),
                ("--accent-hover", "#fcd34d"),
                ("--accent-ink", "#0c1017"),
                ("--accent-soft", "rgba(251, 191, 36, 0.22)"),
                ("--ok", "#34d399"),
                ("--warn", "#fbbf24"),
                ("--danger", "#f87171"),
                ("--info", "#38bdf8"),
                ("--pill-amber-bg", "rgba(245, 158, 11, 0.20)"),
                ("--pill-amber-border", "rgba(251, 191, 36, 0.52)"),
                ("--pill-amber-text", "#fde68a"),
                ("--pill-emerald-bg", "rgba(16, 185, 129, 0.20)"),
                ("--pill-emerald-border", "rgba(52, 211, 153, 0.52)"),
                ("--pill-emerald-text", "#a7f3d0"),
                ("--pill-sky-bg", "rgba(56, 189, 248, 0.20)"),
                ("--pill-sky-border", "rgba(56, 189, 248, 0.52)"),
                ("--pill-sky-text", "#bae6fd"),
                ("--pill-red-bg", "rgba(239, 68, 68, 0.22)"),
                ("--pill-red-border", "rgba(248, 113, 113, 0.58)"),
                ("--pill-red-text", "#fecaca"),
                ("--pill-violet-bg", "rgba(167, 139, 250, 0.22)"),
                ("--pill-violet-border", "rgba(167, 139, 250, 0.52)"),
                ("--pill-violet-text", "#ddd6fe"),
                ("--pill-neutral-bg", "rgba(148, 163, 184, 0.16)"),
                ("--pill-neutral-border", "rgba(148, 163, 184, 0.35)"),
                ("--pill-neutral-text", "#e2e8f0"),
                ("--card-shadow", "0 10px 28px -12px rgba(0, 0, 0, 0.65)"),
                ("--is-light", "0"),
            ],
        ),
        make(
            "slate-cyan",
            "深空青蓝 (护眼深色)",
            &[
                ("--bg-canvas", "#0b1219"),
                ("--bg-surface", "#121d29"),
                ("--bg-elevated", "#192838"),
                ("--bg-input", "#0d1620"),
                ("--bg-hover", "#22364c"),
                ("--border-subtle", "#29415a"),
                ("--border-strong", "#3f6285"),
                ("--text-primary", "#f8fafc"),
                ("--text-secondary", "#d0e2f2"),
                ("--text-muted", "#96b4cf"),
                ("--accent", "#38bdf8"),
                ("--accent-hover", "#7dd3fc"),
                ("--accent-ink", "#081018"),
                ("--accent-soft", "rgba(56, 189, 248, 0.22)"),
                ("--ok", "#34d399"),
                ("--warn", "#fbbf24"),
                ("--danger", "#f87171"),
                ("--info", "#60a5fa"),
                ("--pill-amber-bg", "rgba(245, 158, 11, 0.20)"),
                ("--pill-amber-border", "rgba(251, 191, 36, 0.52)"),
                ("--pill-amber-text", "#fde68a"),
                ("--pill-emerald-bg", "rgba(16, 185, 129, 0.20)"),
                ("--pill-emerald-border", "rgba(52, 211, 153, 0.52)"),
                ("--pill-emerald-text", "#a7f3d0"),
                ("--pill-sky-bg", "rgba(56, 189, 248, 0.22)"),
                ("--pill-sky-border", "rgba(56, 189, 248, 0.56)"),
                ("--pill-sky-text", "#e0f2fe"),
                ("--pill-red-bg", "rgba(239, 68, 68, 0.22)"),
                ("--pill-red-border", "rgba(248, 113, 113, 0.58)"),
                ("--pill-red-text", "#fecaca"),
                ("--pill-violet-bg", "rgba(167, 139, 250, 0.22)"),
                ("--pill-violet-border", "rgba(167, 139, 250, 0.52)"),
                ("--pill-violet-text", "#ddd6fe"),
                ("--pill-neutral-bg", "rgba(148, 163, 184, 0.16)"),
                ("--pill-neutral-border", "rgba(148, 163, 184, 0.35)"),
                ("--pill-neutral-text", "#e2e8f0"),
                ("--card-shadow", "0 10px 28px -12px rgba(0, 0, 0, 0.65)"),
                ("--is-light", "0"),
            ],
        ),
        make(
            "paper-ink",
            "晨光清晰白 (高对比浅色)",
            &[
                ("--bg-canvas", "#eef2f7"),
                ("--bg-surface", "#ffffff"),
                ("--bg-elevated", "#f7f9fc"),
                ("--bg-input", "#ffffff"),
                ("--bg-hover", "#e6edf6"),
                ("--border-subtle", "#cbd5e1"),
                ("--border-strong", "#94a3b8"),
                ("--text-primary", "#0f172a"),
                ("--text-secondary", "#334155"),
                ("--text-muted", "#475569"),
                ("--accent", "#d97706"),
                ("--accent-hover", "#b45309"),
                ("--accent-ink", "#ffffff"),
                ("--accent-soft", "rgba(217, 119, 6, 0.15)"),
                ("--ok", "#047857"),
                ("--warn", "#b45309"),
                ("--danger", "#b91c1c"),
                ("--info", "#0369a1"),
                ("--pill-amber-bg", "#fef3c7"),
                ("--pill-amber-border", "#f59e0b"),
                ("--pill-amber-text", "#92400e"),
                ("--pill-emerald-bg", "#d1fae5"),
                ("--pill-emerald-border", "#10b981"),
                ("--pill-emerald-text", "#065f46"),
                ("--pill-sky-bg", "#e0f2fe"),
                ("--pill-sky-border", "#0284c7"),
                ("--pill-sky-text", "#075985"),
                ("--pill-red-bg", "#fee2e2"),
                ("--pill-red-border", "#ef4444"),
                ("--pill-red-text", "#991b1b"),
                ("--pill-violet-bg", "#ede9fe"),
                ("--pill-violet-border", "#7c3aed"),
                ("--pill-violet-text", "#5b21b6"),
                ("--pill-neutral-bg", "#e2e8f0"),
                ("--pill-neutral-border", "#cbd5e1"),
                ("--pill-neutral-text", "#1e293b"),
                ("--card-shadow", "0 6px 20px -10px rgba(15, 23, 42, 0.14)"),
                ("--is-light", "1"),
            ],
        ),
    ]
}

pub fn default_layout() -> Vec<GridLayoutItem> {
    vec![
        GridLayoutItem { i: "ai-radar".into(), x: 0, y: 0, w: 4, h: 6, min_w: Some(3), min_h: Some(4) },
        GridLayoutItem { i: "tasks-gantt".into(), x: 4, y: 0, w: 8, h: 6, min_w: Some(4), min_h: Some(4) },
        GridLayoutItem { i: "process-monitor".into(), x: 0, y: 6, w: 6, h: 5, min_w: Some(4), min_h: Some(4) },
        GridLayoutItem { i: "ssh-launcher".into(), x: 6, y: 6, w: 3, h: 5, min_w: Some(3), min_h: Some(4) },
        GridLayoutItem { i: "clipboard".into(), x: 9, y: 6, w: 3, h: 5, min_w: Some(3), min_h: Some(4) },
        GridLayoutItem { i: "agy-mini".into(), x: 0, y: 11, w: 6, h: 5, min_w: Some(4), min_h: Some(4) },
        GridLayoutItem { i: "snapshots".into(), x: 6, y: 11, w: 3, h: 5, min_w: Some(3), min_h: Some(4) },
        GridLayoutItem { i: "diy-studio".into(), x: 9, y: 11, w: 3, h: 5, min_w: Some(3), min_h: Some(4) },
    ]
}

fn default_tasks() -> Vec<TaskItem> {
    let ts = now_ms();
    vec![TaskItem {
        id: "task-welcome-1".into(),
        title: "体验 Tauri v2 极速工作台与悬浮胶囊".into(),
        note: "按 Alt+Space 呼出 AGY 命令栏；鼠标移入桌面小胶囊即可速览雷达/任务/SSH/剪贴板。".into(),
        status: "in_progress".into(),
        priority: "high".into(),
        color: "#f59e0b".into(),
        project: "self-tool".into(),
        pinned: true,
        start_date: today_iso(0),
        end_date: today_iso(2),
        progress: 45,
        depends_on: vec![],
        linked_process_key: None,
        created_at: ts,
        updated_at: ts,
    }]
}

fn default_snippets() -> Vec<ClipboardSnippet> {
    let ts = now_ms();
    vec![
        ClipboardSnippet {
            id: "snip-debug-agy".into(),
            title: "排错分析模板（带上下文变量）".into(),
            content: "请分析 {{project}}（分支：{{git.branch}}，环境：{{environment}}）中的以下报错：\n\n```\n{{clipboard}}\n```\n\n请先定位根本原因，再给出最小改动修复方案。".into(),
            category: "AI Prompt".into(),
            tags: vec!["debug".into(), "agy".into(), "template".into()],
            pinned: true,
            is_template: true,
            send_to_agy_default: Some(true),
            updated_at: ts,
        },
        ClipboardSnippet {
            id: "snip-gpu-watch".into(),
            title: "远端 GPU & 显存快速巡检".into(),
            content: "nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv".into(),
            category: "SSH".into(),
            tags: vec!["gpu".into(), "linux".into()],
            pinned: false,
            is_template: false,
            send_to_agy_default: None,
            updated_at: ts,
        },
    ]
}

fn default_ssh_hosts() -> Vec<SshHostProfile> {
    vec![SshHostProfile {
        id: "ssh-sample-dev".into(),
        alias: "dev-box".into(),
        host_name: "192.168.1.100".into(),
        user: Some("ubuntu".into()),
        port: Some(22),
        auth_method: Some("default_key".into()),
        identity_file: None,
        proxy_jump: None,
        has_saved_password: Some(false),
        copy_password_on_connect: None,
        env: "DEV".into(),
        group: "示例主机".into(),
        pinned: true,
        from_ssh_config: Some(false),
        monitor_processes: Some(false),
        presets: vec![
            SshCommandPreset {
                id: "p-gpu".into(),
                label: "查看 GPU".into(),
                command: "nvidia-smi".into(),
                mode: "background".into(),
                dangerous: None,
            },
            SshCommandPreset {
                id: "p-df".into(),
                label: "磁盘空间".into(),
                command: "df -h".into(),
                mode: "background".into(),
                dangerous: None,
            },
        ],
    }]
}

fn detect_default_codex_path() -> String {
    if let Some(local) = dirs::data_local_dir() {
        let base = local.join("OpenAI").join("Codex").join("bin");
        if let Ok(entries) = fs::read_dir(&base) {
            for e in entries.flatten() {
                let candidate = e.path().join("codex.exe");
                if candidate.is_file() {
                    return candidate.to_string_lossy().to_string();
                }
            }
        }
    }
    "codex".to_string()
}

fn detect_default_agy_path() -> String {
    if let Some(local) = dirs::data_local_dir() {
        return local
            .join("agy")
            .join("bin")
            .join("agy.exe")
            .to_string_lossy()
            .to_string();
    }
    "agy".to_string()
}

pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let data = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    let _ = fs::rename(&tmp, path).or_else(|_| {
        let _ = fs::remove_file(path);
        fs::rename(&tmp, path)
    });
    Ok(())
}

pub struct UserdataStore {
    pub userdata_dir: PathBuf,
    pub widgets_dir: PathBuf,
    pub themes_dir: PathBuf,
    pub layouts_dir: PathBuf,
    settings_path: PathBuf,
    db: Mutex<Connection>,
}

impl UserdataStore {
    pub fn new(userdata_dir: PathBuf, default_project_dir: &Path) -> Result<Self, String> {
        let widgets_dir = userdata_dir.join("widgets");
        let themes_dir = userdata_dir.join("themes");
        let layouts_dir = userdata_dir.join("layouts");
        let settings_path = userdata_dir.join("settings.json");

        fs::create_dir_all(&widgets_dir).map_err(|e| e.to_string())?;
        fs::create_dir_all(&themes_dir).map_err(|e| e.to_string())?;
        fs::create_dir_all(&layouts_dir).map_err(|e| e.to_string())?;

        // Open exact same SQLite database (`userdata/workbench.db`, `kv_collections` table)
        let db_path = userdata_dir.join("workbench.db");
        let conn = Connection::open(&db_path).map_err(|e| format!("SQLite open failed: {e}"))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS kv_collections (
               key TEXT PRIMARY KEY,
               json_value TEXT NOT NULL,
               updated_at INTEGER NOT NULL
             );",
        )
        .map_err(|e| e.to_string())?;

        let store = Self {
            userdata_dir,
            widgets_dir,
            themes_dir,
            layouts_dir,
            settings_path,
            db: Mutex::new(conn),
        };
        store.ensure_defaults(default_project_dir);
        Ok(store)
    }

    fn ensure_defaults(&self, project_root: &Path) {
        if !self.settings_path.exists() {
            let defaults = WorkbenchSettings {
                ui_mode: Some("simple".into()),
                font_scale: Some("normal".into()),
                active_project: "self-tool".into(),
                active_project_dir: project_root.to_string_lossy().to_string(),
                theme_id: "obsidian-amber".into(),
                hud_enabled: true,
                hud_edge: "right".into(),
                hud_auto_hide: false,
                hud_position: None,
                shortcuts: ShortcutsConfig {
                    toggle_main: "CommandOrControl+Shift+W".into(),
                    toggle_command_bar: "Alt+Space".into(),
                    toggle_hud: "CommandOrControl+Shift+H".into(),
                },
                agy_cli_path: detect_default_agy_path(),
                agy_default_mode: "default".into(),
                codex_cli_path: detect_default_codex_path(),
                process_poll_interval_ms: 4000,
                lan_hub: LanHubConfig::default(),
                sub2api: None,
                enabled_widgets: default_layout().into_iter().map(|x| x.i).collect(),
                layout_locked: false,
            };
            let _ = write_json_atomic(&self.settings_path, &defaults);
        }

        let themes_file = self.themes_dir.join("themes.json");
        if !themes_file.exists() {
            let _ = write_json_atomic(&themes_file, &default_themes());
        }

        let layout_file = self.layouts_dir.join("default.json");
        if !layout_file.exists() {
            let _ = write_json_atomic(&layout_file, &default_layout());
        }
    }

    pub fn get_settings(&self) -> WorkbenchSettings {
        if let Ok(raw) = fs::read_to_string(&self.settings_path) {
            if let Ok(parsed) = serde_json::from_str::<WorkbenchSettings>(&raw) {
                return parsed;
            }
        }
        let parent = self
            .userdata_dir
            .parent()
            .unwrap_or(&self.userdata_dir)
            .to_path_buf();
        self.ensure_defaults(&parent);
        fs::read_to_string(&self.settings_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(WorkbenchSettings {
                ui_mode: Some("simple".into()),
                font_scale: Some("normal".into()),
                active_project: "self-tool".into(),
                active_project_dir: parent.to_string_lossy().to_string(),
                theme_id: "obsidian-amber".into(),
                hud_enabled: true,
                hud_edge: "right".into(),
                hud_auto_hide: false,
                hud_position: None,
                shortcuts: ShortcutsConfig {
                    toggle_main: "CommandOrControl+Shift+W".into(),
                    toggle_command_bar: "Alt+Space".into(),
                    toggle_hud: "CommandOrControl+Shift+H".into(),
                },
                agy_cli_path: detect_default_agy_path(),
                agy_default_mode: "default".into(),
                codex_cli_path: detect_default_codex_path(),
                process_poll_interval_ms: 4000,
                lan_hub: LanHubConfig::default(),
                sub2api: None,
                enabled_widgets: default_layout().into_iter().map(|x| x.i).collect(),
                layout_locked: false,
            })
    }

    pub fn save_settings_patch(&self, patch: serde_json::Value) -> WorkbenchSettings {
        let current = self.get_settings();
        let mut base = serde_json::to_value(&current).unwrap_or_else(|_| serde_json::json!({}));
        if let (Some(base_obj), Some(patch_obj)) = (base.as_object_mut(), patch.as_object()) {
            for (k, v) in patch_obj {
                if (k == "shortcuts" || k == "lanHub" || k == "sub2api") && v.is_object() {
                    let entry = base_obj
                        .entry(k.clone())
                        .or_insert_with(|| serde_json::json!({}));
                    if let (Some(eo), Some(vo)) = (entry.as_object_mut(), v.as_object()) {
                        for (sk, sv) in vo {
                            eo.insert(sk.clone(), sv.clone());
                        }
                        continue;
                    }
                }
                base_obj.insert(k.clone(), v.clone());
            }
        }
        let merged: WorkbenchSettings = serde_json::from_value(base).unwrap_or(current);
        let _ = write_json_atomic(&self.settings_path, &merged);
        merged
    }

    pub fn get_themes(&self) -> Vec<ThemeTokens> {
        let builtins = default_themes();
        let file = self.themes_dir.join("themes.json");
        if let Ok(raw) = fs::read_to_string(&file) {
            if let Ok(stored) = serde_json::from_str::<Vec<ThemeTokens>>(&raw) {
                let builtin_ids: std::collections::HashSet<&str> =
                    builtins.iter().map(|t| t.id.as_str()).collect();
                let custom: Vec<ThemeTokens> = stored
                    .into_iter()
                    .filter(|t| !builtin_ids.contains(t.id.as_str()))
                    .collect();
                let mut merged = builtins;
                merged.extend(custom);
                return merged;
            }
        }
        builtins
    }

    pub fn save_themes(&self, themes: Vec<ThemeTokens>) -> Vec<ThemeTokens> {
        let _ = write_json_atomic(&self.themes_dir.join("themes.json"), &themes);
        themes
    }

    pub fn get_layouts(&self) -> HashMap<String, Vec<GridLayoutItem>> {
        let mut out = HashMap::new();
        if let Ok(entries) = fs::read_dir(&self.layouts_dir) {
            for e in entries.flatten() {
                let p = e.path();
                if p.extension().and_then(|s| s.to_str()) == Some("json") {
                    if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                        if let Ok(raw) = fs::read_to_string(&p) {
                            if let Ok(items) = serde_json::from_str::<Vec<GridLayoutItem>>(&raw) {
                                out.insert(stem.to_string(), items);
                            }
                        }
                    }
                }
            }
        }
        out.entry("default".into()).or_insert_with(default_layout);
        out
    }

    pub fn save_layout(
        &self,
        name: &str,
        items: Vec<GridLayoutItem>,
    ) -> HashMap<String, Vec<GridLayoutItem>> {
        let safe: String = name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let safe = if safe.is_empty() { "default".into() } else { safe };
        let _ = write_json_atomic(&self.layouts_dir.join(format!("{safe}.json")), &items);
        self.get_layouts()
    }

    fn load_collection<T: DeserializeOwned + Serialize>(&self, key: &str, defaults: T) -> T {
        if let Ok(conn) = self.db.lock() {
            let found: Result<String, _> = conn.query_row(
                "SELECT json_value FROM kv_collections WHERE key = ?1",
                params![key],
                |row| row.get(0),
            );
            if let Ok(raw) = found {
                if let Ok(parsed) = serde_json::from_str::<T>(&raw) {
                    return parsed;
                }
            }
            if let Ok(json_str) = serde_json::to_string(&defaults) {
                let _ = conn.execute(
                    "INSERT INTO kv_collections (key, json_value, updated_at)
                     VALUES (?1, ?2, ?3)
                     ON CONFLICT(key) DO UPDATE SET json_value = excluded.json_value, updated_at = excluded.updated_at",
                    params![key, json_str, now_ms()],
                );
            }
        }
        defaults
    }

    fn save_collection<T: Serialize>(&self, key: &str, value: &T) {
        if let (Ok(conn), Ok(json_str)) = (self.db.lock(), serde_json::to_string(value)) {
            let _ = conn.execute(
                "INSERT INTO kv_collections (key, json_value, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET json_value = excluded.json_value, updated_at = excluded.updated_at",
                params![key, json_str, now_ms()],
            );
        }
    }

    pub fn get_tasks(&self) -> Vec<TaskItem> {
        self.load_collection("tasks", default_tasks())
    }
    pub fn save_tasks(&self, tasks: Vec<TaskItem>) -> Vec<TaskItem> {
        self.save_collection("tasks", &tasks);
        tasks
    }

    pub fn get_watched_processes(&self) -> Vec<WatchedProcessRule> {
        self.load_collection("watchedProcesses", vec![])
    }
    pub fn save_watched_processes(&self, rules: Vec<WatchedProcessRule>) -> Vec<WatchedProcessRule> {
        self.save_collection("watchedProcesses", &rules);
        rules
    }

    pub fn get_ssh_hosts(&self) -> Vec<SshHostProfile> {
        self.load_collection("sshHosts", default_ssh_hosts())
    }
    pub fn save_ssh_hosts(&self, hosts: Vec<SshHostProfile>) -> Vec<SshHostProfile> {
        self.save_collection("sshHosts", &hosts);
        hosts
    }

    pub fn get_snippets(&self) -> Vec<ClipboardSnippet> {
        self.load_collection("snippets", default_snippets())
    }
    pub fn save_snippets(&self, snippets: Vec<ClipboardSnippet>) -> Vec<ClipboardSnippet> {
        self.save_collection("snippets", &snippets);
        snippets
    }

    pub fn get_snapshots(&self) -> Vec<ProjectSnapshot> {
        self.load_collection("snapshots", vec![])
    }
    pub fn save_snapshots(&self, snapshots: Vec<ProjectSnapshot>) -> Vec<ProjectSnapshot> {
        self.save_collection("snapshots", &snapshots);
        snapshots
    }
}

// ---------------------------------------------------------------------------
// Windows DPAPI Encrypted Secret Vault (`CryptProtectData` / `CryptUnprotectData`)
// Never writes plaintext secrets to disk.
// ---------------------------------------------------------------------------

pub struct DpapiVault {
    vault_path: PathBuf,
    lock: Mutex<()>,
}

impl DpapiVault {
    pub fn new(userdata_dir: &Path) -> Self {
        Self {
            vault_path: userdata_dir.join("dpapi-vault.enc.json"),
            lock: Mutex::new(()),
        }
    }

    fn read_map(&self) -> HashMap<String, String> {
        fs::read_to_string(&self.vault_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn write_map(&self, map: &HashMap<String, String>) -> Result<(), String> {
        write_json_atomic(&self.vault_path, map)
    }

    pub fn save_secret(&self, key: &str, plaintext: &str) -> (bool, bool) {
        if key.is_empty() || plaintext.is_empty() {
            return (false, false);
        }
        let _guard = self.lock.lock();
        if let Ok(enc) = dpapi_encrypt(plaintext.as_bytes()) {
            let b64 = base64::engine::general_purpose::STANDARD.encode(enc);
            let mut map = self.read_map();
            map.insert(key.to_string(), b64);
            if self.write_map(&map).is_ok() {
                return (true, true);
            }
        }
        (false, false)
    }

    pub fn get_secret(&self, key: &str) -> Option<String> {
        let _guard = self.lock.lock();
        let map = self.read_map();
        let b64 = map.get(key)?;
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
        let dec = dpapi_decrypt(&bytes).ok()?;
        String::from_utf8(dec).ok()
    }

    pub fn has_secret(&self, key: &str) -> bool {
        let _guard = self.lock.lock();
        self.read_map().contains_key(key)
    }

    pub fn delete_secret(&self, key: &str) {
        let _guard = self.lock.lock();
        let mut map = self.read_map();
        if map.remove(key).is_some() {
            let _ = self.write_map(&map);
        }
    }
}

#[cfg(windows)]
fn dpapi_encrypt(data: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptProtectData(
            &mut input,
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("CryptProtectData failed".into());
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let out = slice.to_vec();
    unsafe {
        LocalFree(output.pbData as *mut _);
    }
    Ok(out)
}

#[cfg(windows)]
fn dpapi_decrypt(data: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &mut input,
            ptr::null_mut(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("CryptUnprotectData failed".into());
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let out = slice.to_vec();
    unsafe {
        LocalFree(output.pbData as *mut _);
    }
    Ok(out)
}

#[cfg(not(windows))]
fn dpapi_encrypt(_data: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI unavailable".into())
}

#[cfg(not(windows))]
fn dpapi_decrypt(_data: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI unavailable".into())
}
