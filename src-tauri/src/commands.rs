use crate::cli::{AgyStartOptions, CodexQuickRunOptions};
use crate::git;
use crate::processes;
use crate::ssh;
use crate::templates;
use crate::types::{
    AgyCliStatus, ClipboardSnippet, FocusModePatch, GridLayoutItem, HookStatusReport,
    IncomingRadarEvent, LoadedDiyWidget, ProcessInfo, ProjectSnapshot, QuotaSnapshot,
    RadarSnapshot, SshExecResult, SshHostProfile, TaskItem, ThemeTokens, WatchedProcessRule,
    WorkbenchBootstrapData, WorkbenchSettings,
};
use crate::AppState;
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

pub const SUB2API_VAULT_KEY: &str = "__selftool_sub2api_api_key__";

fn require_role(window: &WebviewWindow, allowed: &[&str]) -> Result<(), String> {
    let label = window.label();
    if allowed.contains(&label) {
        Ok(())
    } else {
        Err(format!("IPC denied for window role '{label}'"))
    }
}

fn is_safe_local_abs_path(p: &str) -> bool {
    let trimmed = p.trim();
    if trimmed.is_empty() || trimmed.contains(['\r', '\n', '\0']) {
        return false;
    }
    if trimmed.starts_with(r"\\") || trimmed.starts_with("//") {
        return false;
    }
    Path::new(trimmed).is_absolute()
}

fn strip_win_verbatim_prefix(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    s
}

async fn confirm_dialog(app: &AppHandle, title: &str, message: &str, detail: &str) -> bool {
    let full = format!("{message}\n\n{detail}");
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(full)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "确认执行".into(),
            "取消".into(),
        ))
        .show(move |confirmed| {
            let _ = tx.send(confirmed);
        });
    rx.await.unwrap_or(false)
}

fn read_clipboard_sync() -> String {
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.get_text())
        .unwrap_or_default()
}

fn write_clipboard_sync(text: &str) {
    if let Ok(mut cb) = arboard::Clipboard::new() {
        let _ = cb.set_text(text.to_string());
    }
}

#[tauri::command]
pub async fn workbench_bootstrap(
    state: State<'_, Arc<AppState>>,
) -> Result<WorkbenchBootstrapData, String> {
    let settings = state.enrich_settings(state.store.get_settings());
    let layouts = state.store.get_layouts();
    let existing_hosts = state.store.get_ssh_hosts();
    let merged_hosts = ssh::import_from_ssh_config(&existing_hosts);
    if merged_hosts.len() != existing_hosts.len() {
        state.store.save_ssh_hosts(merged_hosts.clone());
    }
    let ssh_hosts = state.enrich_ssh_hosts(merged_hosts);
    let cli_status = state
        .cli
        .get_cli_status(&settings.agy_cli_path, &settings.codex_cli_path, false)
        .await;
    let quota = state.quota.get_cached().await;
    let now = chrono::Utc::now().timestamp_millis();
    let radar = state.radar.lock().unwrap().get_snapshot(now);
    let hook_status = state.hooks.get_status(state.pipe_state.stats());

    Ok(WorkbenchBootstrapData {
        settings,
        themes: state.store.get_themes(),
        layouts,
        active_layout_name: "default".into(),
        tasks: state.store.get_tasks(),
        watched_processes: state.store.get_watched_processes(),
        ssh_hosts,
        snippets: state.store.get_snippets(),
        snapshots: state.store.get_snapshots(),
        diy_widgets: state.widgets.list_widgets(),
        radar,
        quota,
        cli_status,
        hook_status,
        userdata_dir: state.store.userdata_dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn workbench_window_control(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    action: String,
) {
    state.handle_window_control(&app, &action);
}

#[tauri::command]
pub fn workbench_open_path(
    window: WebviewWindow,
    target_path: String,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    if !is_safe_local_abs_path(&target_path) {
        return Ok(json!({ "ok": false, "error": "仅允许打开本机绝对路径（已拦截 UNC/相对路径）" }));
    }
    let canonical = match std::fs::canonicalize(target_path.trim()) {
        Ok(p) => p,
        Err(e) => return Ok(json!({ "ok": false, "error": e.to_string() })),
    };
    let clean = strip_win_verbatim_prefix(&canonical);
    if !is_safe_local_abs_path(&clean) {
        return Ok(json!({ "ok": false, "error": "目标真实路径不合法" }));
    }
    let is_dir = canonical.is_dir();
    let mut cmd = std::process::Command::new("explorer.exe");
    if is_dir {
        cmd.arg(&clean);
    } else {
        cmd.arg(format!("/select,{clean}"));
    }
    match cmd.spawn() {
        Ok(_) => Ok(json!({ "ok": true })),
        Err(e) => Ok(json!({ "ok": false, "error": e.to_string() })),
    }
}

#[tauri::command]
pub fn settings_save(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    patch: Value,
) -> Result<WorkbenchSettings, String> {
    require_role(&window, &["main"])?;
    let updated = state.enrich_settings(state.store.save_settings_patch(patch));
    state.on_settings_updated(&app, &updated);
    Ok(updated)
}

#[tauri::command]
pub fn themes_save(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    themes: Vec<ThemeTokens>,
) -> Result<Vec<ThemeTokens>, String> {
    require_role(&window, &["main"])?;
    Ok(state.store.save_themes(themes))
}

#[tauri::command]
pub fn layout_save(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    name: String,
    items: Vec<GridLayoutItem>,
) -> Result<HashMap<String, Vec<GridLayoutItem>>, String> {
    require_role(&window, &["main"])?;
    Ok(state.store.save_layout(&name, items))
}

#[tauri::command]
pub fn tasks_save(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    tasks: Vec<TaskItem>,
) -> Result<Vec<TaskItem>, String> {
    require_role(&window, &["main"])?;
    let saved = state.store.save_tasks(tasks);
    state.broadcast_tasks(&app);
    Ok(saved)
}

#[tauri::command]
pub fn tasks_toggle_status(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    task_id: String,
) -> Result<Vec<TaskItem>, String> {
    require_role(&window, &["main", "hud"])?;
    let current = state.store.get_tasks();
    let mut changed = false;
    let now = chrono::Utc::now().timestamp_millis();
    let next: Vec<TaskItem> = current
        .into_iter()
        .map(|mut t| {
            if t.id == task_id {
                changed = true;
                let done = t.status != "done";
                t.status = if done { "done".into() } else { "todo".into() };
                t.progress = if done { 100 } else { 0 };
                t.updated_at = now;
            }
            t
        })
        .collect();
    if !changed {
        return Ok(next);
    }
    let saved = state.store.save_tasks(next);
    state.broadcast_tasks(&app);
    Ok(saved)
}

#[tauri::command]
pub fn watchlist_save(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    rules: Vec<WatchedProcessRule>,
) -> Result<Vec<WatchedProcessRule>, String> {
    require_role(&window, &["main"])?;
    Ok(state.store.save_watched_processes(rules))
}

#[tauri::command]
pub async fn processes_list(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<ProcessInfo>, String> {
    require_role(&window, &["main"])?;
    let hosts = state.store.get_ssh_hosts();
    let lan_hub = state.store.get_settings().lan_hub;
    Ok(processes::list_all_processes(&hosts, &lan_hub).await)
}

#[tauri::command]
pub async fn processes_terminate(
    app: AppHandle,
    window: WebviewWindow,
    pid: u32,
    expected_create_time: Option<String>,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    let approved = confirm_dialog(
        &app,
        "确认停止进程",
        &format!("确定要停止本机进程 PID {pid} 及其子进程吗？"),
        "将核验进程启动时间以防误杀其他程序。",
    )
    .await;
    if !approved {
        return Ok(json!({ "ok": false, "error": "用户已取消" }));
    }
    Ok(processes::terminate_local_process(pid, expected_create_time.as_deref()).await)
}

#[tauri::command]
pub fn ssh_save_hosts(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    hosts: Vec<SshHostProfile>,
) -> Result<Vec<SshHostProfile>, String> {
    require_role(&window, &["main"])?;
    let saved = state.enrich_ssh_hosts(state.store.save_ssh_hosts(hosts));
    state.broadcast_hud_quick_data(&app);
    Ok(saved)
}

#[tauri::command]
pub fn ssh_import_config(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<SshHostProfile>, String> {
    require_role(&window, &["main"])?;
    let merged = ssh::import_from_ssh_config(&state.store.get_ssh_hosts());
    let saved = state.enrich_ssh_hosts(state.store.save_ssh_hosts(merged));
    state.broadcast_hud_quick_data(&app);
    Ok(saved)
}

#[tauri::command]
pub async fn ssh_pick_identity_file(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let ssh_dir = home.join(".ssh");
    let default_dir = if ssh_dir.is_dir() { ssh_dir } else { home };

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择 SSH 私钥文件")
        .set_directory(default_dir)
        .pick_file(move |p| {
            let _ = tx.send(p);
        });

    match rx.await.ok().flatten() {
        Some(fp) => Ok(json!({ "canceled": false, "filePath": fp.to_string() })),
        None => Ok(json!({ "canceled": true })),
    }
}

#[tauri::command]
pub fn ssh_save_password(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    host_id: String,
    password: String,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    let (ok, persisted) = state.vault.save_secret(&host_id, &password);
    let hosts: Vec<SshHostProfile> = state
        .store
        .get_ssh_hosts()
        .into_iter()
        .map(|mut h| {
            if h.id == host_id {
                h.has_saved_password = Some(ok);
            }
            h
        })
        .collect();
    state.store.save_ssh_hosts(hosts);
    state.broadcast_hud_quick_data(&app);
    Ok(json!({ "ok": ok, "persisted": persisted }))
}

#[tauri::command]
pub fn ssh_delete_password(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    host_id: String,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    state.vault.delete_secret(&host_id);
    let hosts: Vec<SshHostProfile> = state
        .store
        .get_ssh_hosts()
        .into_iter()
        .map(|mut h| {
            if h.id == host_id {
                h.has_saved_password = Some(false);
            }
            h
        })
        .collect();
    state.store.save_ssh_hosts(hosts);
    state.broadcast_hud_quick_data(&app);
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn ssh_test_connection(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    host_id: String,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    let hosts = state.store.get_ssh_hosts();
    let Some(host) = hosts.iter().find(|h| h.id == host_id) else {
        return Ok(json!({ "ok": false, "latencyMs": 0, "message": "未找到该主机配置" }));
    };
    let (ok, latency_ms, message) = ssh::test_connection(host).await;
    Ok(json!({ "ok": ok, "latencyMs": latency_ms, "message": message }))
}

#[tauri::command]
pub async fn ssh_open_terminal(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    host_id: String,
    initial_command: Option<String>,
) -> Result<Value, String> {
    require_role(&window, &["main", "hud"])?;
    let hosts = state.store.get_ssh_hosts();
    let Some(host) = hosts.iter().find(|h| h.id == host_id).cloned() else {
        return Ok(json!({ "ok": false, "error": "未找到对应的已保存 SSH 主机配置" }));
    };

    let mut resolved_command = initial_command;
    if window.label() == "hud" {
        if let Some(ref req_cmd) = resolved_command {
            if let Some(preset) = host
                .presets
                .iter()
                .find(|p| p.id == *req_cmd || p.command == *req_cmd)
            {
                resolved_command = Some(preset.command.clone());
            } else {
                return Ok(json!({
                    "ok": false,
                    "blocked": true,
                    "reasons": ["浮窗仅允许执行已保存的预设快捷指令"]
                }));
            }
        }
    }

    let mut approved = false;
    if let Some(ref cmd) = resolved_command {
        let (requires_confirm, reasons) = ssh::assess_ssh_command_risk(&host, cmd);
        if requires_confirm {
            approved = confirm_dialog(
                &app,
                &format!("SSH 危险操作二次确认 [{}]", host.env),
                &format!("目标主机：{} ({})", host.alias, host.host_name),
                &format!("命令：{cmd}\n\n风险原因：{}", reasons.join("；")),
            )
            .await;
            if !approved {
                return Ok(json!({
                    "ok": false,
                    "blocked": true,
                    "reasons": ["用户取消执行"]
                }));
            }
        }
    }

    let mut res = ssh::open_interactive_terminal(&host, resolved_command.as_deref(), approved).await;

    let mut password_copied = false;
    if res.get("ok").and_then(|v| v.as_bool()) == Some(true)
        && host.auth_method.as_deref() == Some("password")
        && host.copy_password_on_connect == Some(true)
        && state.vault.has_secret(&host.id)
    {
        if let Some(pwd) = state.vault.get_secret(&host.id) {
            write_clipboard_sync(&pwd);
            password_copied = true;
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                if read_clipboard_sync() == pwd {
                    write_clipboard_sync("");
                }
            });
        }
    }

    if let Some(obj) = res.as_object_mut() {
        obj.insert("passwordCopied".into(), json!(password_copied));
    }
    Ok(res)
}

#[tauri::command]
pub async fn ssh_run_command(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    host_id: String,
    command: String,
) -> Result<SshExecResult, String> {
    require_role(&window, &["main"])?;
    let hosts = state.store.get_ssh_hosts();
    let Some(host) = hosts.iter().find(|h| h.id == host_id).cloned() else {
        return Ok(SshExecResult {
            host_id,
            command,
            exit_code: None,
            stdout: String::new(),
            stderr: "未找到对应的已保存 SSH 主机配置".into(),
            duration_ms: 0,
            blocked: Some(true),
            block_reason: Some("主机未保存".into()),
        });
    };

    let (requires_confirm, reasons) = ssh::assess_ssh_command_risk(&host, &command);
    let mut approved = false;
    if requires_confirm {
        approved = confirm_dialog(
            &app,
            &format!("SSH 后台指令确认 [{}]", host.env),
            &format!("将在 {} ({}) 执行远程命令", host.alias, host.host_name),
            &format!("命令：{command}\n\n风险提示：{}", reasons.join("；")),
        )
        .await;
        if !approved {
            return Ok(SshExecResult {
                host_id,
                command,
                exit_code: None,
                stdout: String::new(),
                stderr: String::new(),
                duration_ms: 0,
                blocked: Some(true),
                block_reason: Some("用户已取消".into()),
            });
        }
    }

    Ok(ssh::run_background_command(&host, &command, approved).await)
}

#[tauri::command]
pub fn snippets_save(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    snippets: Vec<ClipboardSnippet>,
) -> Result<Vec<ClipboardSnippet>, String> {
    require_role(&window, &["main"])?;
    let saved = state.store.save_snippets(snippets);
    state.broadcast_hud_quick_data(&app);
    Ok(saved)
}

#[tauri::command]
pub fn clipboard_read(window: WebviewWindow) -> Result<String, String> {
    // HUD intentionally does not get clipboard_read (least privilege)
    require_role(&window, &["main", "command"])?;
    Ok(read_clipboard_sync())
}

#[tauri::command]
pub fn clipboard_write(window: WebviewWindow, text: String) -> Result<(), String> {
    require_role(&window, &["main", "command", "hud"])?;
    write_clipboard_sync(&text);
    Ok(())
}

#[tauri::command]
pub async fn clipboard_resolve_template(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    template: String,
    overrides: Option<HashMap<String, String>>,
) -> Result<Value, String> {
    require_role(&window, &["main", "command", "hud"])?;
    let map = overrides.unwrap_or_default();
    let cwd = map
        .get("cwd")
        .cloned()
        .unwrap_or_else(|| state.store.get_settings().active_project_dir);
    let branch = if map.contains_key("git.branch") {
        None
    } else {
        let (is_repo, br, _) = git::inspect_workspace(&cwd).await;
        if is_repo { br } else { None }
    };
    let clip = if window.label() == "hud" && !template.contains("{{clipboard}}") {
        String::new()
    } else {
        read_clipboard_sync()
    };
    Ok(templates::resolve_template(
        &template,
        &clip,
        &map,
        branch.as_deref(),
    ))
}

#[tauri::command]
pub fn snapshots_save(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    snapshots: Vec<ProjectSnapshot>,
) -> Result<Vec<ProjectSnapshot>, String> {
    require_role(&window, &["main"])?;
    Ok(state.store.save_snapshots(snapshots))
}

#[tauri::command]
pub async fn snapshots_run_cmd(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    snapshot_id: String,
    command_index: usize,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    let snaps = state.store.get_snapshots();
    let Some(snap) = snaps.iter().find(|s| s.id == snapshot_id) else {
        return Ok(json!({ "ok": false, "error": "未找到对应的已保存项目快照命令" }));
    };
    let Some(entry) = snap.launch_commands.get(command_index) else {
        return Ok(json!({ "ok": false, "error": "未找到对应的已保存项目快照命令" }));
    };

    let target_cwd = entry.cwd.as_deref().unwrap_or(&snap.project_dir);
    if !is_safe_local_abs_path(target_cwd) {
        return Ok(json!({ "ok": false, "error": format!("工作目录不合法: {target_cwd}") }));
    }
    let canonical = match std::fs::canonicalize(target_cwd) {
        Ok(p) if p.is_dir() => p,
        Ok(_) => return Ok(json!({ "ok": false, "error": format!("工作目录不是文件夹: {target_cwd}") })),
        Err(_) => return Ok(json!({ "ok": false, "error": format!("工作目录不存在: {target_cwd}") })),
    };
    let real_cwd = strip_win_verbatim_prefix(&canonical);

    let approved = confirm_dialog(
        &app,
        "启动项目快照命令",
        &format!("确认在新终端运行「{} · {}」？", snap.name, entry.label),
        &format!("目录：{real_cwd}\n命令：{}", entry.command),
    )
    .await;
    if !approved {
        return Ok(json!({ "ok": false, "error": "用户已取消" }));
    }

    let utf16: Vec<u8> = entry
        .command
        .encode_utf16()
        .flat_map(|u| u.to_le_bytes())
        .collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
    let escaped_cwd = real_cwd.replace(';', r"\;");

    let wt_res = std::process::Command::new("wt.exe")
        .args([
            "new-tab",
            "-d",
            &escaped_cwd,
            "powershell.exe",
            "-NoProfile",
            "-NoExit",
            "-EncodedCommand",
            &encoded,
        ])
        .spawn();

    if wt_res.is_ok() {
        return Ok(json!({ "ok": true }));
    }

    match std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NoExit", "-EncodedCommand", &encoded])
        .current_dir(&real_cwd)
        .spawn()
    {
        Ok(_) => Ok(json!({ "ok": true })),
        Err(e) => Ok(json!({ "ok": false, "error": e.to_string() })),
    }
}

#[tauri::command]
pub fn radar_get(state: State<'_, Arc<AppState>>) -> RadarSnapshot {
    let now = chrono::Utc::now().timestamp_millis();
    state.radar.lock().unwrap().get_snapshot(now)
}

#[tauri::command]
pub async fn quota_get(state: State<'_, Arc<AppState>>) -> Result<QuotaSnapshot, String> {
    Ok(state.fetch_quota_snapshot(false).await)
}

#[tauri::command]
pub async fn quota_refresh(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<QuotaSnapshot, String> {
    Ok(state.broadcast_quota(&app, true).await)
}

#[tauri::command]
pub async fn quota_save_sub2api_key(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    api_key: String,
    base_url: Option<String>,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    let cleaned = api_key.trim();
    if cleaned.is_empty() {
        return Ok(json!({ "ok": false, "persisted": false }));
    }
    if let Some(url) = base_url {
        let cur = state.store.get_settings();
        let enabled = cur.sub2api.as_ref().map(|s| s.enabled).unwrap_or(true);
        state.store.save_settings_patch(json!({
            "sub2api": {
                "enabled": enabled,
                "baseUrl": url.trim()
            }
        }));
    }
    let (ok, persisted) = state.vault.save_secret(SUB2API_VAULT_KEY, cleaned);
    let _ = state.broadcast_quota(&app, true).await;
    Ok(json!({ "ok": ok, "persisted": persisted }))
}

#[tauri::command]
pub async fn quota_delete_sub2api_key(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    state.vault.delete_secret(SUB2API_VAULT_KEY);
    let _ = state.broadcast_quota(&app, true).await;
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn quota_test_sub2api(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    base_url: String,
    api_key_input: Option<String>,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    let key = api_key_input
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| state.vault.get_secret(SUB2API_VAULT_KEY))
        .or_else(|| std::env::var("SUB2API_API_KEY").ok())
        .unwrap_or_default();

    if key.is_empty() {
        return Ok(json!({ "ok": false, "message": "请先输入 Sub2API API Key (sk-...)" }));
    }

    let (ok, report) = state
        .quota
        .query_sub2api_usage(&base_url, &key, None, None, None)
        .await;
    if ok {
        if let Some(first) = report.buckets.first() {
            let detail = first
                .detail
                .as_deref()
                .map(|d| format!(" ({d})"))
                .unwrap_or_default();
            return Ok(json!({
                "ok": true,
                "message": format!("连接成功！{} · {} {}%{}", first.group, first.label, first.remaining_percent, detail)
            }));
        }
    }
    let msg = report
        .error
        .or(report.note)
        .unwrap_or_else(|| "连接成功但未返回周额度窗口".into());
    Ok(json!({ "ok": ok, "message": msg }))
}

#[tauri::command]
pub fn radar_dismiss(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    run_id: String,
) -> Result<RadarSnapshot, String> {
    require_role(&window, &["main", "hud"])?;
    {
        state.radar.lock().unwrap().dismiss(&run_id);
    }
    state.broadcast_radar(&app);
    Ok(state
        .radar
        .lock()
        .unwrap()
        .get_snapshot(chrono::Utc::now().timestamp_millis()))
}

#[tauri::command]
pub fn radar_dismiss_completed(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<RadarSnapshot, String> {
    require_role(&window, &["main", "hud"])?;
    {
        state.radar.lock().unwrap().dismiss_completed();
    }
    state.broadcast_radar(&app);
    Ok(state
        .radar
        .lock()
        .unwrap()
        .get_snapshot(chrono::Utc::now().timestamp_millis()))
}

#[tauri::command]
pub fn radar_set_focus(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    patch: FocusModePatch,
) -> Result<RadarSnapshot, String> {
    require_role(&window, &["main", "hud"])?;
    let (focus, flushed) = { state.radar.lock().unwrap().set_focus_mode(patch) };
    if flushed > 0 {
        state.send_notification(
            &app,
            "专注模式已结束",
            &format!("专注期间有 {flushed} 个 AI 任务已完成，可在雷达面板查看。"),
            focus.sound_enabled,
        );
    }
    state.broadcast_radar(&app);
    Ok(state
        .radar
        .lock()
        .unwrap()
        .get_snapshot(chrono::Utc::now().timestamp_millis()))
}

#[tauri::command]
pub fn radar_inject_test(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    event: IncomingRadarEvent,
) -> Result<RadarSnapshot, String> {
    require_role(&window, &["main"])?;
    if !cfg!(debug_assertions) {
        return Err("Test IPC disabled in release builds".into());
    }
    state.handle_incoming_radar_event(&app, event);
    Ok(state
        .radar
        .lock()
        .unwrap()
        .get_snapshot(chrono::Utc::now().timestamp_millis()))
}

#[tauri::command]
pub async fn git_diff_summary(window: WebviewWindow, cwd: String) -> Result<String, String> {
    require_role(&window, &["main"])?;
    Ok(git::get_git_diff_summary(&cwd).await)
}

#[tauri::command]
pub async fn git_create_worktree(
    window: WebviewWindow,
    cwd: String,
    branch_name: String,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    Ok(git::create_worktree(&cwd, &branch_name).await)
}

#[tauri::command]
pub fn hooks_status(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<HookStatusReport, String> {
    require_role(&window, &["main"])?;
    Ok(state.hooks.get_status(state.pipe_state.stats()))
}

#[tauri::command]
pub fn hooks_install(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    target: String,
) -> Result<HookStatusReport, String> {
    require_role(&window, &["main"])?;
    if target == "codex" || target == "both" {
        state.hooks.install_codex_hooks()?;
    }
    if target == "agy" || target == "both" {
        state.hooks.install_agy_hooks()?;
    }
    Ok(state.hooks.get_status(state.pipe_state.stats()))
}

#[tauri::command]
pub fn hooks_uninstall(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    target: String,
) -> Result<HookStatusReport, String> {
    require_role(&window, &["main"])?;
    if target == "codex" || target == "both" {
        state.hooks.uninstall_codex_hooks()?;
    }
    if target == "agy" || target == "both" {
        state.hooks.uninstall_agy_hooks()?;
    }
    Ok(state.hooks.get_status(state.pipe_state.stats()))
}

#[tauri::command]
pub async fn hooks_smoke_test(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    agent: String,
    event_name: String,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    let settings = state.store.get_settings();
    let cwd = if settings.active_project_dir.is_empty() {
        std::env::current_dir()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|_| ".".into())
    } else {
        settings.active_project_dir
    };
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let sample_file = PathBuf::from(&cwd).join("src").join("shared").join("types.ts");

    let payload = if agent == "agy" {
        let transcript = home
            .join(".gemini")
            .join("antigravity")
            .join("brain")
            .join("p0-smoke-agy")
            .join("transcript.jsonl");
        json!({
            "conversationId": "p0-smoke-agy",
            "cwd": cwd,
            "workspacePaths": [cwd],
            "modelName": "gemini-4-neon-high",
            "transcriptPath": transcript.to_string_lossy(),
            "hookEventName": event_name,
            "toolCall": {
                "id": "tool-smoke-1",
                "name": "edit_file",
                "args": { "Path": sample_file.to_string_lossy() }
            },
            "terminationReason": "NO_TOOL_CALL",
            "fullyIdle": true
        })
    } else {
        json!({
            "session_id": "p0-smoke-codex",
            "turn_id": "turn-1",
            "cwd": cwd,
            "model": "gpt-6.3-astra",
            "reasoning_effort": "high",
            "hook_event_name": event_name,
            "tool_name": "apply_patch",
            "tool_input": { "file_path": sample_file.to_string_lossy() },
            "terminationReason": "completed",
            "fullyIdle": true
        })
    };

    Ok(state.hooks.run_smoke_test(&agent, &event_name, payload).await)
}

#[tauri::command]
pub async fn cli_status(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<AgyCliStatus, String> {
    require_role(&window, &["main", "command"])?;
    let s = state.store.get_settings();
    Ok(state
        .cli
        .get_cli_status(&s.agy_cli_path, &s.codex_cli_path, true)
        .await)
}

#[tauri::command]
pub async fn cli_start_agy(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    opts: AgyStartOptions,
) -> Result<Value, String> {
    require_role(&window, &["main", "command"])?;
    let s = state.store.get_settings();
    let (on_stream, on_radar, on_rekey) = state.make_cli_callbacks(&app);
    Ok(state
        .cli
        .start_agy_run(&s.agy_cli_path, opts, on_stream, on_radar, on_rekey)
        .await)
}

#[tauri::command]
pub async fn cli_start_codex(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    opts: CodexQuickRunOptions,
) -> Result<Value, String> {
    require_role(&window, &["main", "command"])?;
    let s = state.store.get_settings();
    let (on_stream, on_radar, on_rekey) = state.make_cli_callbacks(&app);
    Ok(state
        .cli
        .start_codex_run(&s.codex_cli_path, opts, on_stream, on_radar, on_rekey)
        .await)
}

#[tauri::command]
pub async fn cli_cancel(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    session_key: String,
) -> Result<bool, String> {
    require_role(&window, &["main", "command"])?;
    let (on_stream, on_radar, _) = state.make_cli_callbacks(&app);
    Ok(state
        .cli
        .cancel_run(&session_key, &on_stream, &on_radar)
        .await)
}

#[tauri::command]
pub fn widgets_list(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<LoadedDiyWidget>, String> {
    require_role(&window, &["main"])?;
    Ok(state.widgets.list_widgets())
}

#[tauri::command]
pub fn widgets_install(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    manifest: Value,
    html_content: String,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    Ok(state.widgets.install_widget(manifest, html_content))
}

#[tauri::command]
pub fn widgets_remove(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    widget_id: String,
) -> Result<Value, String> {
    require_role(&window, &["main"])?;
    Ok(state.widgets.remove_widget(&widget_id))
}

#[tauri::command]
pub fn widgets_build_gen_prompt(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    requirement: String,
) -> Result<String, String> {
    require_role(&window, &["main"])?;
    Ok(state.widgets.build_agy_widget_gen_prompt(&requirement))
}

#[tauri::command]
pub fn notify_simple(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    title: String,
    body: String,
) -> Result<(), String> {
    require_role(&window, &["main", "hud"])?;
    let sound = state
        .radar
        .lock()
        .unwrap()
        .get_snapshot(chrono::Utc::now().timestamp_millis())
        .focus
        .sound_enabled;
    state.send_notification(&app, &title, &body, sound);
    Ok(())
}
