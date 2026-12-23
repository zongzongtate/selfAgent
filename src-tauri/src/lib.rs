pub mod cli;
pub mod commands;
pub mod git;
pub mod hooks;
pub mod pipe;
pub mod processes;
pub mod quota;
pub mod radar;
pub mod ssh;
pub mod storage;
pub mod templates;
pub mod types;
pub mod watcher;
pub mod widgets;
pub mod win32_hud;

use crate::cli::AgyCliService;
use crate::commands::SUB2API_VAULT_KEY;
use crate::hooks::HookManager;
use crate::pipe::{get_default_radar_pipe_name, spawn_named_pipe_server, PipeCollectorState};
use crate::quota::QuotaService;
use crate::radar::RadarEngine;
use crate::storage::{DpapiVault, UserdataStore};
use crate::types::{
    AgentKind, AgyStreamEvent, FocusModePatch, IncomingRadarEvent, QuotaSnapshot, SshHostProfile,
    Sub2ApiQuotaConfig, WorkbenchSettings,
};
use crate::watcher::spawn_desktop_session_watcher;
use crate::widgets::WidgetService;
use crate::win32_hud::{get_system_idle_seconds, strip_hud_win32_frame, HudController, HudMode};

use notify::{RecursiveMode, Watcher};
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;

pub struct AppState {
    pub store: Arc<UserdataStore>,
    pub vault: Arc<DpapiVault>,
    pub radar: Arc<Mutex<RadarEngine>>,
    pub pipe_state: Arc<PipeCollectorState>,
    pub hooks: Arc<HookManager>,
    pub quota: Arc<QuotaService>,
    pub cli: Arc<AgyCliService>,
    pub widgets: Arc<WidgetService>,
    pub hud: Arc<HudController>,
    pub is_quitting: Arc<AtomicBool>,
    pub git_cooldown: Arc<Mutex<HashMap<String, i64>>>,
}

impl AppState {
    pub fn enrich_ssh_hosts(&self, hosts: Vec<SshHostProfile>) -> Vec<SshHostProfile> {
        hosts
            .into_iter()
            .map(|mut h| {
                h.has_saved_password = Some(self.vault.has_secret(&h.id));
                h
            })
            .collect()
    }

    pub fn enrich_settings(&self, mut raw: WorkbenchSettings) -> WorkbenchSettings {
        let suggested = self.quota.get_suggested_sub2api_url();
        let has_key =
            self.vault.has_secret(SUB2API_VAULT_KEY) || std::env::var("SUB2API_API_KEY").is_ok();
        let enabled = raw.sub2api.as_ref().map(|s| s.enabled).unwrap_or(true);
        let base_url = raw
            .sub2api
            .as_ref()
            .map(|s| s.base_url.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(suggested);
        raw.sub2api = Some(Sub2ApiQuotaConfig {
            enabled,
            base_url,
            has_api_key: Some(has_key),
        });
        raw
    }

    pub fn broadcast_radar(&self, app: &AppHandle) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let now = chrono::Utc::now().timestamp_millis();
        let snap = self.radar.lock().unwrap().get_snapshot(now);
        let _ = app.emit("push:radar-updated", &snap);
        if let Some(tray) = app.tray_by_id("main-tray") {
            let tip = format!(
                "SelfTool 工作台 · AI运行 {} · 待处理 {} · 刚完成 {}",
                snap.counts.running, snap.counts.needs_attention, snap.counts.completed_unseen
            );
            let _ = tray.set_tooltip(Some(tip));
        }
    }

    pub fn broadcast_hud_quick_data(&self, app: &AppHandle) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        if let Some(hud) = app.get_webview_window("hud") {
            let ssh_hosts = self.enrich_ssh_hosts(self.store.get_ssh_hosts());
            let snippets = self.store.get_snippets();
            let tasks = self.store.get_tasks();
            let _ = hud.emit(
                "push:hud-data-updated",
                json!({
                    "sshHosts": ssh_hosts,
                    "snippets": snippets,
                    "tasks": tasks
                }),
            );
        }
    }

    pub fn broadcast_tasks(&self, app: &AppHandle) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let tasks = self.store.get_tasks();
        let _ = app.emit("push:tasks-updated", &tasks);
        self.broadcast_hud_quick_data(app);
    }

    pub async fn fetch_quota_snapshot(&self, force: bool) -> QuotaSnapshot {
        let settings = self.store.get_settings();
        let agy_exe = self.cli.resolve_agy_exe(&settings.agy_cli_path).await;
        let sub2api_key = self
            .vault
            .get_secret(SUB2API_VAULT_KEY)
            .or_else(|| std::env::var("SUB2API_API_KEY").ok());
        self.quota
            .get_snapshot(force, agy_exe, settings.sub2api, sub2api_key)
            .await
    }

    pub async fn broadcast_quota(&self, app: &AppHandle, force: bool) -> QuotaSnapshot {
        let snap = self.fetch_quota_snapshot(force).await;
        if !self.is_quitting.load(Ordering::Relaxed) {
            let _ = app.emit("push:quota-updated", &snap);
        }
        snap
    }

    pub fn send_notification(&self, app: &AppHandle, title: &str, body: &str, _sound: bool) {
        let _ = app.notification().builder().title(title).body(body).show();
    }

    pub fn handle_incoming_radar_event(self: &Arc<Self>, app: &AppHandle, event: IncomingRadarEvent) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let is_complete = event.event_type == "turn_complete";
        let (run, notifications, sound_enabled) = {
            let mut engine = self.radar.lock().unwrap();
            let (run, intents) = engine.ingest(event);
            let sound = engine
                .get_snapshot(chrono::Utc::now().timestamp_millis())
                .focus
                .sound_enabled;
            (run, intents, sound)
        };

        if let Some(cwd) = run.cwd.clone() {
            let norm = cwd.to_lowercase();
            let now = chrono::Utc::now().timestamp_millis();
            let should_inspect = {
                let mut map = self.git_cooldown.lock().unwrap();
                let last = map.get(&norm).copied().unwrap_or(0);
                if now - last > 2000 {
                    map.insert(norm, now);
                    true
                } else {
                    false
                }
            };
            if should_inspect {
                let st = Arc::clone(self);
                let app_c = app.clone();
                tauri::async_runtime::spawn(async move {
                    let (is_repo, branch, dirty_files) = git::inspect_workspace(&cwd).await;
                    if is_repo {
                        {
                            st.radar
                                .lock()
                                .unwrap()
                                .update_git_dirty(&cwd, branch, dirty_files);
                        }
                        st.broadcast_radar(&app_c);
                    }
                });
            }
        }

        for intent in notifications {
            self.send_notification(app, &intent.title, &intent.body, sound_enabled);
        }

        self.broadcast_radar(app);

        if is_complete {
            let st = Arc::clone(self);
            let app_c = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = st.broadcast_quota(&app_c, true).await;
            });
        }
    }

    pub fn make_cli_callbacks(
        self: &Arc<Self>,
        app: &AppHandle,
    ) -> (
        Arc<dyn Fn(AgyStreamEvent) + Send + Sync>,
        Arc<dyn Fn(IncomingRadarEvent) + Send + Sync>,
        Arc<dyn Fn(AgentKind, String, String) + Send + Sync>,
    ) {
        let app_s = app.clone();
        let on_stream = Arc::new(move |ev: AgyStreamEvent| {
            let _ = app_s.emit("push:agy-stream", &ev);
        });

        let st_r = Arc::clone(self);
        let app_r = app.clone();
        let on_radar = Arc::new(move |ev: IncomingRadarEvent| {
            st_r.handle_incoming_radar_event(&app_r, ev);
        });

        let st_k = Arc::clone(self);
        let app_k = app.clone();
        let on_rekey = Arc::new(move |agent: AgentKind, old_id: String, new_id: String| {
            let changed = st_k.radar.lock().unwrap().rekey_run(&agent, &old_id, &new_id);
            if changed {
                st_k.broadcast_radar(&app_k);
            }
        });

        (on_stream, on_radar, on_rekey)
    }

    pub fn on_settings_updated(self: &Arc<Self>, app: &AppHandle, updated: &WorkbenchSettings) {
        register_global_shortcuts(app, self, updated);

        let themes = self.store.get_themes();
        if let Some(active) = themes
            .iter()
            .find(|t| t.id == updated.theme_id)
            .or_else(|| themes.first())
        {
            let _ = app.emit(
                "push:theme-updated",
                json!({
                    "theme": active,
                    "fontScale": updated.font_scale.as_deref().unwrap_or("normal")
                }),
            );
        }

        if let Some(hud) = app.get_webview_window("hud") {
            if updated.hud_enabled {
                let _ = hud.show();
                strip_hud_win32_frame(&hud);
            } else {
                let _ = hud.hide();
            }
        }

        let st = Arc::clone(self);
        let app_c = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = st.broadcast_quota(&app_c, true).await;
        });
    }

    pub fn handle_window_control(self: &Arc<Self>, app: &AppHandle, action: &str) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let main = app.get_webview_window("main");
        let hud = app.get_webview_window("hud");
        match action {
            "minimize" => {
                if let Some(w) = main {
                    let _ = w.minimize();
                }
            }
            "maximize" => {
                if let Some(w) = main {
                    if w.is_maximized().unwrap_or(false) {
                        let _ = w.unmaximize();
                    } else {
                        let _ = w.maximize();
                    }
                }
            }
            "hide" | "close" => {
                if let Some(w) = main {
                    let _ = w.hide();
                }
            }
            "show-main" => {
                if let Some(w) = main {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            "toggle-command" => {
                toggle_command_window(app);
            }
            "toggle-hud" => {
                if let Some(w) = hud {
                    if w.is_visible().unwrap_or(false) {
                        let _ = w.hide();
                    } else {
                        let _ = w.show();
                        strip_hud_win32_frame(&w);
                    }
                }
            }
            "hud-pill" | "hud-collapse" => {
                if let Some(w) = hud {
                    self.hud.resize_to_mode(app, &w, HudMode::Pill);
                }
            }
            "hud-mini" => {
                if let Some(w) = hud {
                    self.hud.resize_to_mode(app, &w, HudMode::Mini);
                }
            }
            "hud-hover-leave" => {
                if self.hud.current_mode() == HudMode::Mini {
                    self.hud.start_hover_leave_watch(app);
                }
            }
            "hud-expand" => {
                if let Some(w) = hud {
                    self.hud.resize_to_mode(app, &w, HudMode::Expanded);
                }
            }
            _ => {}
        }
    }
}

fn resolve_persistent_paths() -> (PathBuf, PathBuf) {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            // Portable mode: SelfTool.exe sitting right next to `userdata/` (e.g. d:\tools\self-tool\SelfTool.exe)
            if exe_dir.join("userdata").is_dir() || exe_dir.join("package.json").is_file() {
                return (exe_dir.join("userdata"), exe_dir.to_path_buf());
            }
            // Dev / cargo target build: src-tauri/target/{debug,release}/self-tool.exe -> repo root
            if let Some(repo_root) = exe_dir
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.parent())
            {
                if repo_root.join("package.json").is_file() || repo_root.join("userdata").is_dir() {
                    return (repo_root.join("userdata"), repo_root.to_path_buf());
                }
            }
            return (exe_dir.join("userdata"), exe_dir.to_path_buf());
        }
    }
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    (cwd.join("userdata"), cwd)
}

fn normalize_shortcut(raw: &str) -> String {
    raw.trim()
        .replace("CommandOrControl", "CmdOrCtrl")
        .replace("Command", "Super")
}

fn register_global_shortcuts(app: &AppHandle, state: &Arc<AppState>, settings: &WorkbenchSettings) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let reg = |raw: &str, cb: Box<dyn Fn(&AppHandle) + Send + Sync + 'static>| {
        let accel = normalize_shortcut(raw);
        if accel.is_empty() {
            return;
        }
        let _ = gs.on_shortcut(accel.as_str(), move |app_h, _sc, ev| {
            if ev.state() == ShortcutState::Pressed {
                cb(app_h);
            }
        });
    };

    reg(
        &settings.shortcuts.toggle_main,
        Box::new(|app_h| {
            if let Some(w) = app_h.get_webview_window("main") {
                if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
                    let _ = w.hide();
                } else {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        }),
    );

    reg(
        &settings.shortcuts.toggle_command_bar,
        Box::new(|app_h| {
            toggle_command_window(app_h);
        }),
    );

    let st_hud = Arc::clone(state);
    reg(
        &settings.shortcuts.toggle_hud,
        Box::new(move |app_h| {
            st_hud.handle_window_control(app_h, "toggle-hud");
        }),
    );
}

fn toggle_command_window(app: &AppHandle) {
    if let Some(cmd) = app.get_webview_window("command") {
        if cmd.is_visible().unwrap_or(false) {
            let _ = cmd.hide();
        } else {
            let _ = cmd.show();
            strip_hud_win32_frame(&cmd);
            let _ = cmd.set_focus();
        }
        return;
    }

    let (x, y) = if let Ok(Some(mon)) = app.primary_monitor() {
        let scale = mon.scale_factor();
        let mw = mon.size().width as f64 / scale;
        let mx = mon.position().x as f64 / scale;
        let my = mon.position().y as f64 / scale;
        (mx + ((mw - 720.0) / 2.0).max(20.0), my + 96.0)
    } else {
        (400.0, 96.0)
    };

    if let Ok(win) = WebviewWindowBuilder::new(
        app,
        "command",
        WebviewUrl::App("index.html#/command".into()),
    )
    .title("")
    .inner_size(720.0, 480.0)
    .position(x, y)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .minimizable(false)
    .maximizable(false)
    .visible(true)
    .build()
    {
        strip_hud_win32_frame(&win);
        let _ = win.set_focus();
        let w_clone = win.clone();
        win.on_window_event(move |ev| {
            if let WindowEvent::Focused(false) = ev {
                let _ = w_clone.hide();
            }
        });
    }
}

fn create_main_window(app: &AppHandle, state: &Arc<AppState>) -> Option<WebviewWindow> {
    let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html#/main".into()))
        .title("SelfTool — 个人工作台")
        .inner_size(1320.0, 860.0)
        .min_inner_size(940.0, 620.0)
        .decorations(false)
        .resizable(true)
        .center()
        .visible(true)
        .build()
        .ok()?;

    let quitting = Arc::clone(&state.is_quitting);
    let w_clone = win.clone();
    win.on_window_event(move |ev| {
        if let WindowEvent::CloseRequested { api, .. } = ev {
            if !quitting.load(Ordering::Relaxed) {
                api.prevent_close();
                let _ = w_clone.hide();
            }
        }
    });

    Some(win)
}

fn create_hud_window(
    app: &AppHandle,
    state: &Arc<AppState>,
    settings: &WorkbenchSettings,
) -> Option<WebviewWindow> {
    let (pw, ph) = HudMode::Pill.logical_size();
    let (init_x, init_y) = if let Some(ref pos) = settings.hud_position {
        (pos.x as f64, pos.y as f64)
    } else if let Ok(Some(mon)) = app.primary_monitor() {
        let scale = mon.scale_factor();
        let mx = mon.position().x as f64 / scale;
        let my = mon.position().y as f64 / scale;
        let mw = mon.size().width as f64 / scale;
        let mh = mon.size().height as f64 / scale;
        let rx = if settings.hud_edge == "left" {
            mx + 12.0
        } else {
            mx + mw - pw - 12.0
        };
        (rx, my + mh * 0.18)
    } else {
        (1600.0, 180.0)
    };

    let win = WebviewWindowBuilder::new(app, "hud", WebviewUrl::App("index.html#/hud".into()))
        .title("")
        .inner_size(pw, ph)
        .min_inner_size(60.0, 24.0)
        .position(init_x, init_y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .visible(settings.hud_enabled)
        .build()
        .ok()?;

    state.hud.apply_initial_pill_bounds(&win, init_x, init_y);

    let hud_ctrl = Arc::clone(&state.hud);
    let store = Arc::clone(&state.store);
    let w_clone = win.clone();
    win.on_window_event(move |ev| {
        if let WindowEvent::Moved(_) = ev {
            hud_ctrl.on_user_moved(&w_clone, &store);
        }
    });

    Some(win)
}

fn setup_tray(app: &AppHandle, state: &Arc<AppState>) -> tauri::Result<()> {
    let show_main = MenuItem::with_id(app, "tray_main", "打开主工作台", true, None::<&str>)?;
    let show_cmd = MenuItem::with_id(
        app,
        "tray_cmd",
        "呼出 AGY 命令栏 (Alt+Space)",
        true,
        None::<&str>,
    )?;
    let toggle_hud = MenuItem::with_id(app, "tray_hud", "显示/隐藏悬浮胶囊", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let notify_done = MenuItem::with_id(
        app,
        "tray_all_done",
        "所有 AI 跑完后提醒我",
        true,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "完全退出 SelfTool", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &show_main,
            &show_cmd,
            &toggle_hud,
            &sep1,
            &notify_done,
            &sep2,
            &quit_item,
        ],
    )?;

    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?;

    let st_menu = Arc::clone(state);
    TrayIconBuilder::with_id("main-tray")
        .icon(icon)
        .tooltip("SelfTool 工作台")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app_h = tray.app_handle();
                if let Some(w) = app_h.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        })
        .on_menu_event(move |app_h, ev| match ev.id.as_ref() {
            "tray_main" => {
                if let Some(w) = app_h.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            "tray_cmd" => toggle_command_window(app_h),
            "tray_hud" => st_menu.handle_window_control(app_h, "toggle-hud"),
            "tray_all_done" => {
                {
                    st_menu.radar.lock().unwrap().set_focus_mode(FocusModePatch {
                        notify_when_all_done: Some(true),
                        ..Default::default()
                    });
                }
                st_menu.broadcast_radar(app_h);
            }
            "tray_quit" => {
                st_menu.is_quitting.store(true, Ordering::Relaxed);
                app_h.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

fn spawn_widgets_watcher(app: AppHandle, state: Arc<AppState>) {
    let dir = state.store.widgets_dir.clone();
    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        let Ok(mut watcher) = notify::recommended_watcher(move |res| {
            let _ = tx.send(res);
        }) else {
            return;
        };
        if watcher.watch(&dir, RecursiveMode::Recursive).is_err() {
            return;
        }
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(5);
        for res in rx {
            if state.is_quitting.load(Ordering::Relaxed) {
                break;
            }
            if res.is_ok() && last_emit.elapsed().as_millis() > 400 {
                last_emit = std::time::Instant::now();
                let list = state.widgets.list_widgets();
                let _ = app.emit("push:diy-widgets-reloaded", &list);
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let (userdata_dir, default_project_dir) = resolve_persistent_paths();
    let store = Arc::new(
        UserdataStore::new(userdata_dir.clone(), &default_project_dir)
            .expect("Failed to initialize SelfTool userdata store"),
    );
    let settings = store.get_settings();
    let initial_anchor = settings.hud_position.as_ref().map(|p| (p.x, p.y));

    let pipe_name = get_default_radar_pipe_name();
    let hooks = Arc::new(HookManager::new(pipe_name.clone()));
    let _ = hooks.ensure_forwarder_deployed();

    let state = Arc::new(AppState {
        vault: Arc::new(DpapiVault::new(&userdata_dir)),
        radar: Arc::new(Mutex::new(RadarEngine::new())),
        pipe_state: PipeCollectorState::new(pipe_name),
        hooks,
        quota: Arc::new(QuotaService::new()),
        cli: Arc::new(AgyCliService::new()),
        widgets: Arc::new(WidgetService::new(store.widgets_dir.clone())),
        hud: Arc::new(HudController::new(initial_anchor)),
        is_quitting: Arc::new(AtomicBool::new(false)),
        git_cooldown: Arc::new(Mutex::new(HashMap::new())),
        store,
    });

    let state_setup = Arc::clone(&state);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::workbench_bootstrap,
            commands::workbench_window_control,
            commands::workbench_open_path,
            commands::settings_save,
            commands::themes_save,
            commands::layout_save,
            commands::tasks_save,
            commands::tasks_toggle_status,
            commands::watchlist_save,
            commands::processes_list,
            commands::processes_terminate,
            commands::ssh_save_hosts,
            commands::ssh_import_config,
            commands::ssh_pick_identity_file,
            commands::ssh_save_password,
            commands::ssh_delete_password,
            commands::ssh_test_connection,
            commands::ssh_open_terminal,
            commands::ssh_run_command,
            commands::snippets_save,
            commands::clipboard_read,
            commands::clipboard_write,
            commands::clipboard_resolve_template,
            commands::snapshots_save,
            commands::snapshots_run_cmd,
            commands::radar_get,
            commands::quota_get,
            commands::quota_refresh,
            commands::quota_save_sub2api_key,
            commands::quota_delete_sub2api_key,
            commands::quota_test_sub2api,
            commands::radar_dismiss,
            commands::radar_dismiss_completed,
            commands::radar_set_focus,
            commands::radar_inject_test,
            commands::git_diff_summary,
            commands::git_create_worktree,
            commands::hooks_status,
            commands::hooks_install,
            commands::hooks_uninstall,
            commands::hooks_smoke_test,
            commands::cli_status,
            commands::cli_start_agy,
            commands::cli_start_codex,
            commands::cli_cancel,
            commands::widgets_list,
            commands::widgets_install,
            commands::widgets_remove,
            commands::widgets_build_gen_prompt,
            commands::notify_simple,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            let init_settings = state_setup.store.get_settings();

            let _ = create_main_window(&handle, &state_setup);
            let _ = create_hud_window(&handle, &state_setup, &init_settings);
            let _ = setup_tray(&handle, &state_setup);
            register_global_shortcuts(&handle, &state_setup, &init_settings);

            // 1. Named Pipe server for AGY/Codex hook events
            let st_pipe = Arc::clone(&state_setup);
            let app_pipe = handle.clone();
            spawn_named_pipe_server(
                Arc::clone(&state_setup.pipe_state),
                Arc::new(move |ev| {
                    st_pipe.handle_incoming_radar_event(&app_pipe, ev);
                }),
            );

            // 2. Adaptive Desktop Session Watcher (AGY + Codex live detection)
            let st_watch = Arc::clone(&state_setup);
            let app_watch = handle.clone();
            spawn_desktop_session_watcher(Arc::new(move |ev| {
                st_watch.handle_incoming_radar_event(&app_watch, ev);
            }));

            // 3. 10s Radar sweep loop (TTL expiry + stale unknown detection)
            let st_sweep = Arc::clone(&state_setup);
            let app_sweep = handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut tick = tokio::time::interval(std::time::Duration::from_secs(10));
                loop {
                    tick.tick().await;
                    if st_sweep.is_quitting.load(Ordering::Relaxed) {
                        break;
                    }
                    let (removed, unknown) = st_sweep
                        .radar
                        .lock()
                        .unwrap()
                        .sweep(chrono::Utc::now().timestamp_millis());
                    if !removed.is_empty() || !unknown.is_empty() {
                        st_sweep.broadcast_radar(&app_sweep);
                    }
                }
            });

            // 4. Initial + 5-min idle-aware Quota refresh loop
            let st_quota = Arc::clone(&state_setup);
            let app_quota = handle.clone();
            tauri::async_runtime::spawn(async move {
                let _ = st_quota.broadcast_quota(&app_quota, true).await;
                let mut tick = tokio::time::interval(std::time::Duration::from_secs(300));
                tick.tick().await; // skip immediate tick
                loop {
                    tick.tick().await;
                    if st_quota.is_quitting.load(Ordering::Relaxed) {
                        break;
                    }
                    if get_system_idle_seconds() > 300 {
                        continue;
                    }
                    let _ = st_quota.broadcast_quota(&app_quota, true).await;
                }
            });

            // 5. DIY widgets hot-reload watcher
            spawn_widgets_watcher(handle, Arc::clone(&state_setup));

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running SelfTool Tauri application");
}
