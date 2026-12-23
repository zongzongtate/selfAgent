use crate::storage::UserdataStore;
use crate::types::HudPosition;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewWindow};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HudMode {
    Pill,
    Mini,
    Expanded,
}

impl HudMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            HudMode::Pill => "pill",
            HudMode::Mini => "mini",
            HudMode::Expanded => "expanded",
        }
    }

    pub fn logical_size(&self) -> (f64, f64) {
        match self {
            HudMode::Pill => (96.0, 34.0),
            HudMode::Mini => (176.0, 158.0),
            HudMode::Expanded => (396.0, 472.0),
        }
    }
}

pub struct HudController {
    mode: Mutex<HudMode>,
    pill_anchor: Mutex<Option<(i32, i32)>>, // Logical coords of pill top-left
    programmatic_resize: AtomicBool,
    last_user_move_ms: AtomicI64,
    hover_watch_gen: AtomicU64,
    collapse_gen: AtomicU64,
    save_gen: AtomicU64,
}

impl HudController {
    pub fn new(initial_anchor: Option<(i32, i32)>) -> Self {
        Self {
            mode: Mutex::new(HudMode::Pill),
            pill_anchor: Mutex::new(initial_anchor),
            programmatic_resize: AtomicBool::new(false),
            last_user_move_ms: AtomicI64::new(0),
            hover_watch_gen: AtomicU64::new(0),
            collapse_gen: AtomicU64::new(0),
            save_gen: AtomicU64::new(0),
        }
    }

    pub fn apply_initial_pill_bounds(self: &Arc<Self>, win: &WebviewWindow, x: f64, y: f64) {
        let wa = work_area_logical(win);
        let (pw, ph) = HudMode::Pill.logical_size();
        let clamped = clamp_logical(x.round() as i32, y.round() as i32, pw as i32, ph as i32, wa);
        *self.pill_anchor.lock().unwrap() = Some(clamped);
        *self.mode.lock().unwrap() = HudMode::Pill;
        self.apply_bounds(win, clamped.0 as f64, clamped.1 as f64, pw, ph);
    }

    pub fn current_mode(&self) -> HudMode {
        *self.mode.lock().unwrap()
    }

    pub fn is_programmatic_resize(&self) -> bool {
        self.programmatic_resize.load(Ordering::Relaxed)
    }

    pub fn on_user_moved(self: &Arc<Self>, win: &WebviewWindow, store: &Arc<UserdataStore>) {
        if self.is_programmatic_resize() {
            return;
        }
        self.last_user_move_ms
            .store(chrono::Utc::now().timestamp_millis(), Ordering::Relaxed);
        let scale = win.scale_factor().unwrap_or(1.0);
        let Ok(pos) = win.outer_position() else { return };
        let Ok(size) = win.outer_size() else { return };
        let lx = (pos.x as f64 / scale).round() as i32;
        let ly = (pos.y as f64 / scale).round() as i32;
        let lw = (size.width as f64 / scale).round() as i32;

        let mode = self.current_mode();
        let (pw, ph) = HudMode::Pill.logical_size();
        let anchor = if mode == HudMode::Pill {
            (lx, ly)
        } else {
            let (wa_x, wa_y, wa_w, wa_h) = work_area_logical(win);
            let on_right = (lx + lw / 2) > (wa_x + wa_w / 2);
            let raw_x = if on_right { lx + lw - pw as i32 } else { lx };
            clamp_logical(raw_x, ly, pw as i32, ph as i32, (wa_x, wa_y, wa_w, wa_h))
        };

        *self.pill_anchor.lock().unwrap() = Some(anchor);
        // Debounce disk persistence so active dragging performs ZERO disk I/O (144fps smooth)
        let gen = self.save_gen.fetch_add(1, Ordering::Relaxed) + 1;
        let ctrl = Arc::clone(self);
        let store_c = Arc::clone(store);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(320)).await;
            if ctrl.save_gen.load(Ordering::Relaxed) != gen {
                return;
            }
            if let Some(final_anchor) = *ctrl.pill_anchor.lock().unwrap() {
                let _ = store_c.save_settings_patch(serde_json::json!({
                    "hudPosition": HudPosition { x: final_anchor.0, y: final_anchor.1 }
                }));
            }
        });
    }

    pub fn resize_to_mode(
        self: &Arc<Self>,
        app: &AppHandle,
        win: &WebviewWindow,
        target: HudMode,
    ) {
        // Cancel pending hover watch & pending collapse shrink
        self.hover_watch_gen.fetch_add(1, Ordering::Relaxed);
        let cgen = self.collapse_gen.fetch_add(1, Ordering::Relaxed) + 1;

        let scale = win.scale_factor().unwrap_or(1.0);
        let cur_mode = self.current_mode();
        if cur_mode == HudMode::Pill {
            if let Ok(pos) = win.outer_position() {
                let lx = (pos.x as f64 / scale).round() as i32;
                let ly = (pos.y as f64 / scale).round() as i32;
                *self.pill_anchor.lock().unwrap() = Some((lx, ly));
            }
        }

        let wa = work_area_logical(win);
        let (pw, ph) = HudMode::Pill.logical_size();
        let (tw, th) = target.logical_size();
        let anchor = self.pill_anchor.lock().unwrap().unwrap_or_else(|| {
            (wa.0 + wa.2 - pw as i32 - 12, wa.1 + (wa.3 as f64 * 0.18) as i32)
        });

        if target == HudMode::Pill {
            let clamped = clamp_logical(anchor.0, anchor.1, pw as i32, ph as i32, wa);
            *self.pill_anchor.lock().unwrap() = Some(clamped);
            *self.mode.lock().unwrap() = HudMode::Pill;
            // Paint pill UI FIRST so shrinking the HWND never clips the old mini header bar
            let _ = win.emit("push:hud-mode", "pill");

            let ctrl = Arc::clone(self);
            let app_c = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(28)).await;
                if ctrl.collapse_gen.load(Ordering::Relaxed) != cgen {
                    return;
                }
                if ctrl.current_mode() != HudMode::Pill {
                    return;
                }
                if let Some(hud) = app_c.get_webview_window("hud") {
                    ctrl.apply_bounds(&hud, clamped.0 as f64, clamped.1 as f64, pw, ph);
                }
            });
            return;
        }

        let on_right = (anchor.0 + (pw as i32) / 2) > (wa.0 + wa.2 / 2);
        let desired_x = if on_right {
            anchor.0 + pw as i32 - tw as i32
        } else {
            anchor.0
        };
        let clamped = clamp_logical(desired_x, anchor.1, tw as i32, th as i32, wa);

        *self.mode.lock().unwrap() = target;
        self.apply_bounds(win, clamped.0 as f64, clamped.1 as f64, tw, th);
        let _ = win.emit("push:hud-mode", target.as_str());

        if target == HudMode::Mini {
            self.start_hover_leave_watch(app);
        }
    }

    pub fn start_hover_leave_watch(self: &Arc<Self>, app: &AppHandle) {
        if self.current_mode() != HudMode::Mini {
            return;
        }
        let gen = self.hover_watch_gen.fetch_add(1, Ordering::Relaxed) + 1;
        let ctrl = Arc::clone(self);
        let app_c = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut outside_ticks = 0u32;
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(140)).await;
                if ctrl.hover_watch_gen.load(Ordering::Relaxed) != gen {
                    return;
                }
                if ctrl.current_mode() != HudMode::Mini {
                    return;
                }
                let Some(hud) = app_c.get_webview_window("hud") else {
                    return;
                };
                // Win32 bulletproof drag lock: NEVER collapse while left mouse button is pressed
                // or within 500ms of dragging the window!
                let now = chrono::Utc::now().timestamp_millis();
                if is_left_mouse_button_down()
                    || (now - ctrl.last_user_move_ms.load(Ordering::Relaxed) < 500)
                    || is_cursor_inside_window(&hud, 16)
                {
                    outside_ticks = 0;
                    continue;
                }
                outside_ticks += 1;
                if outside_ticks >= 2 {
                    ctrl.resize_to_mode(&app_c, &hud, HudMode::Pill);
                    return;
                }
            }
        });
    }

    fn apply_bounds(self: &Arc<Self>, win: &WebviewWindow, x: f64, y: f64, w: f64, h: f64) {
        self.programmatic_resize.store(true, Ordering::Relaxed);
        strip_hud_win32_frame(win);
        #[cfg(windows)]
        {
            if !set_win32_bounds_atomic(win, x, y, w, h) {
                let _ = win.set_size(LogicalSize::new(w, h));
                let _ = win.set_position(LogicalPosition::new(x, y));
            }
        }
        #[cfg(not(windows))]
        {
            let _ = win.set_size(LogicalSize::new(w, h));
            let _ = win.set_position(LogicalPosition::new(x, y));
        }
        let ctrl = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(140)).await;
            ctrl.programmatic_resize.store(false, Ordering::Relaxed);
        });
    }
}

fn work_area_logical(win: &WebviewWindow) -> (i32, i32, i32, i32) {
    let scale = win.scale_factor().unwrap_or(1.0);
    if let Ok(Some(mon)) = win.current_monitor().or_else(|_| win.primary_monitor()) {
        let pos = mon.position();
        let size = mon.size();
        return (
            (pos.x as f64 / scale).round() as i32,
            (pos.y as f64 / scale).round() as i32,
            (size.width as f64 / scale).round() as i32,
            // Reserve ~44px for Windows taskbar cleanly
            ((size.height as f64 / scale).round() as i32 - 44).max(400),
        );
    }
    (0, 0, 1920, 1036)
}

fn clamp_logical(x: i32, y: i32, w: i32, h: i32, wa: (i32, i32, i32, i32)) -> (i32, i32) {
    let min_x = wa.0 + 4;
    let max_x = (wa.0 + wa.2 - w - 4).max(min_x);
    let min_y = wa.1 + 4;
    let max_y = (wa.1 + wa.3 - h - 4).max(min_y);
    (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
}

/// Atomically moves + resizes a Win32 HUD HWND in a single `SetWindowPos` call
/// (zero 1-frame size/position split flicker, keeps topmost Z-order, never steals focus).
#[cfg(windows)]
fn set_win32_bounds_atomic(win: &WebviewWindow, lx: f64, ly: f64, lw: f64, lh: f64) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOOWNERZORDER,
    };
    let Ok(hwnd_wrap) = win.hwnd() else { return false };
    let scale = win.scale_factor().unwrap_or(1.0);
    let px = (lx * scale).round() as i32;
    let py = (ly * scale).round() as i32;
    let pw = (lw * scale).round() as i32;
    let ph = (lh * scale).round() as i32;
    unsafe {
        SetWindowPos(
            hwnd_wrap.0,
            HWND_TOPMOST,
            px,
            py,
            pw,
            ph,
            SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        ) != 0
    }
}

/// Strips Win32 non-client caption/frame bits and disables Windows 11 DWM native border/rounding
/// on transparent frameless HUD/Command windows so Windows 11 DWM can NEVER draw a white top bar.
#[cfg(windows)]
pub fn strip_hud_win32_frame(win: &WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_CAPTION, WS_MAXIMIZEBOX, WS_MINIMIZEBOX,
        WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    let Ok(hwnd_wrap) = win.hwnd() else { return };
    let hwnd = hwnd_wrap.0;
    unsafe {
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        let stripped = (style
            & !(WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU))
            | WS_POPUP;
        if stripped != style {
            SetWindowLongW(hwnd, GWL_STYLE, stripped as i32);
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }

        let no_round = DWMWCP_DONOTROUND as u32;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &no_round as *const _ as *const _,
            std::mem::size_of::<u32>() as u32,
        );
        let no_border = DWMWA_COLOR_NONE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR as u32,
            &no_border as *const _ as *const _,
            std::mem::size_of::<u32>() as u32,
        );
    }
}

#[cfg(not(windows))]
pub fn strip_hud_win32_frame(_win: &WebviewWindow) {}

#[cfg(windows)]
pub fn is_left_mouse_button_down() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    unsafe { (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0 }
}

#[cfg(not(windows))]
pub fn is_left_mouse_button_down() -> bool {
    false
}

#[cfg(windows)]
fn is_cursor_inside_window(win: &WebviewWindow, pad_logical: i32) -> bool {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut pt = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut pt) } == 0 {
        return false;
    }
    let Ok(pos) = win.outer_position() else { return false };
    let Ok(size) = win.outer_size() else { return false };
    let scale = win.scale_factor().unwrap_or(1.0);
    let pad = (pad_logical as f64 * scale).round() as i32;
    pt.x >= pos.x - pad
        && pt.x <= pos.x + size.width as i32 + pad
        && pt.y >= pos.y - pad
        && pt.y <= pos.y + size.height as i32 + pad
}

#[cfg(not(windows))]
fn is_cursor_inside_window(_win: &WebviewWindow, _pad: i32) -> bool {
    false
}

#[cfg(windows)]
pub fn get_system_idle_seconds() -> u64 {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut lii = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    if unsafe { GetLastInputInfo(&mut lii) } == 0 {
        return 0;
    }
    let now = unsafe { GetTickCount() };
    (now.wrapping_sub(lii.dwTime) / 1000) as u64
}

#[cfg(not(windows))]
pub fn get_system_idle_seconds() -> u64 {
    0
}
