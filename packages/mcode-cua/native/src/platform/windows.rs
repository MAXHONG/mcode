#![allow(non_upper_case_globals)]

use crate::image_util::encode_rgba_screenshot;
use crate::platform::snapshot_store::SnapshotStore;
use crate::platform::{
    find_matching_app, is_app_frontmost, is_interactive_kind, with_preserved_clipboard, NativePlatform,
};
use crate::protocol::{
    append_truncation_note, compute_fingerprint, parse_key_chord, render_ax_tree, ActionStrategy, ActionTarget, AppInfo,
    AppRef, AxElement, Bounds, CaptureAppParams, CaptureResult, ClickParams, DaemonError,
    DragParams, HealthResult, KeyParams, MouseButton, PasteParams, PerformActionParams,
    ScreenshotPayload, ScrollDirection, ScrollParams, SelectTextParams, SetValueParams, TypeParams,
    WindowInfo, DAEMON_VERSION,
};
use std::collections::HashMap;
use std::ffi::c_void;
use std::path::Path;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use windows::core::{BSTR, Interface};
use windows::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, SRCCOPY,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationExpandCollapsePattern,
    IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern, IUIAutomationTextPattern,
    IUIAutomationTogglePattern, IUIAutomationTreeWalker, IUIAutomationValuePattern,
    TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start, TextUnit_Character,
    UIA_ButtonControlTypeId, UIA_TextPatternId,
    UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId, UIA_DataItemControlTypeId,
    UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_ExpandCollapsePatternId,
    UIA_HyperlinkControlTypeId, UIA_InvokePatternId, UIA_ListItemControlTypeId,
    UIA_MenuItemControlTypeId, UIA_RadioButtonControlTypeId, UIA_SelectionItemPatternId,
    UIA_SliderControlTypeId, UIA_SpinnerControlTypeId, UIA_TabItemControlTypeId,
    UIA_TextControlTypeId, UIA_TogglePatternId, UIA_TreeItemControlTypeId, UIA_ValuePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE,
    MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL,
    MOUSEINPUT, VIRTUAL_KEY, VK_BACK, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_F1,
    VK_F10, VK_F11, VK_F12, VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8, VK_F9, VK_HOME,
    VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB,
    VK_UP,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetSystemMetrics, GetWindowRect, GetWindowTextLengthW,
    GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, SM_CXVIRTUALSCREEN,
    SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

const PW_RENDERFULLCONTENT_FLAG: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(0x00000002);

struct FrozenElement {
    handle: IUIAutomationElement,
    meta: AxElement,
}

#[allow(dead_code)]
struct FrozenSnapshot {
    session_id: String,
    app: AppInfo,
    window: WindowInfo,
    elements: Vec<FrozenElement>,
}

pub struct WindowsPlatform {
    uia: Option<IUIAutomation>,
    snapshots: SnapshotStore<FrozenSnapshot>,
    seq: u64,
}

impl WindowsPlatform {
    pub fn new() -> Self {
        // 必须在任何窗口坐标/UIA/SendInput 调用前开启每显示器 DPI V2 感知，防止高缩放屏坐标偏移
        let _ = unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let uia: Option<IUIAutomation> =
            unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok() };
        Self {
            uia,
            snapshots: SnapshotStore::new(),
            seq: 0,
        }
    }

    fn next_state_id(&mut self) -> String {
        self.seq += 1;
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        format!("win-state-{}-{ts:x}", self.seq)
    }

    fn resolve_frozen_element(
        &self,
        session_id: &str,
        state_id: Option<&str>,
        index: usize,
    ) -> Result<&FrozenElement, DaemonError> {
        let (_, snap) = self
            .snapshots
            .resolve(session_id, state_id)
            .map_err(|e| e.into_daemon_error())?;
        snap.elements.get(index).ok_or_else(|| {
            DaemonError::new(
                "element_unavailable",
                format!(
                    "Element index {index} is out of bounds (total {}).",
                    snap.elements.len()
                ),
            )
        })
    }

    fn resolve_target_point(
        &self,
        session_id: &str,
        state_id: Option<&str>,
        target: &ActionTarget,
    ) -> Result<(f64, f64), DaemonError> {
        match target {
            ActionTarget::Coordinate { x, y } => Ok((*x, *y)),
            ActionTarget::Element { index } => {
                let el = self.resolve_frozen_element(session_id, state_id, *index)?;
                if let Ok(rect) = unsafe { el.handle.CurrentBoundingRectangle() } {
                    let w = rect.right - rect.left;
                    let h = rect.bottom - rect.top;
                    if w > 0 && h > 0 {
                        return Ok((rect.left as f64 + w as f64 / 2.0, rect.top as f64 + h as f64 / 2.0));
                    }
                }
                let b = &el.meta.bounds;
                Ok((
                    b.x as f64 + b.width as f64 / 2.0,
                    b.y as f64 + b.height as f64 / 2.0,
                ))
            }
        }
    }

    /// 解析冻结元素所属快照的 App pid（用于前台校验）。
    fn snapshot_pid(&self, session_id: &str, state_id: Option<&str>) -> Option<u32> {
        self.snapshots
            .resolve(session_id, state_id)
            .ok()
            .map(|(_, snap)| snap.app.pid)
    }

    /// 全局按键回退前确认目标 App 在前台；否则按键会落到用户当前前台窗口（spec §4.11）。
    fn target_is_frontmost(&self, session_id: &str, state_id: Option<&str>, app_ref: Option<&AppRef>) -> bool {
        let apps = enumerate_win_apps();
        let pid = self
            .snapshot_pid(session_id, state_id)
            .or_else(|| app_ref.and_then(|r| find_matching_app(&apps, Some(r)).map(|a| a.pid)));
        pid.map(|p| is_app_frontmost(&apps, p)).unwrap_or(false)
    }

    fn assert_foreground_if_event(
        &self,
        strategy: ActionStrategy,
        app_ref: Option<&AppRef>,
    ) -> Result<(), DaemonError> {
        if strategy != ActionStrategy::Event {
            return Ok(());
        }
        let Some(r) = app_ref else {
            return Ok(());
        };
        let apps = enumerate_win_apps();
        let active = apps.iter().find(|a| a.active);
        let Some(target) = find_matching_app(&apps, Some(r)) else {
            return Err(DaemonError::new(
                "foreground_required",
                "Target application is not running; strategy='event' requires it to be frontmost.",
            ));
        };
        if active.map(|a| a.pid) != Some(target.pid) {
            return Err(DaemonError::new(
                "foreground_required",
                format!(
                    "Target application {} (pid {}) is not frontmost; strategy='event' refused to send global input.",
                    target.name.as_deref().unwrap_or("unknown"),
                    target.pid
                ),
            ));
        }
        Ok(())
    }
}

impl NativePlatform for WindowsPlatform {
    fn health(&mut self) -> Result<HealthResult, DaemonError> {
        let ready = self.uia.is_some();
        Ok(HealthResult {
            version: DAEMON_VERSION.to_string(),
            platform: "win32".to_string(),
            backend: "mcode-native-windows-uia-sendinput".to_string(),
            ready,
            accessibility: if ready { "granted" } else { "denied" }.to_string(),
            screen_recording: "granted".to_string(),
            capabilities: vec![
                "ax_tree".into(),
                "frozen_handles".into(),
                "background_actions".into(),
                "window_capture".into(),
                "send_input".into(),
                "clipboard_preserve".into(),
            ],
            message: if ready {
                None
            } else {
                Some("Failed to initialize Windows COM IUIAutomation.".into())
            },
        })
    }

    fn request_access(&mut self) -> Result<HealthResult, DaemonError> {
        self.health()
    }

    fn list_apps(&mut self) -> Result<Vec<AppInfo>, DaemonError> {
        Ok(enumerate_win_apps())
    }

    fn list_windows(&mut self, app_ref: Option<&AppRef>) -> Result<Vec<WindowInfo>, DaemonError> {
        let apps = enumerate_win_apps();
        let target_pid = app_ref.and_then(|r| find_matching_app(&apps, Some(r)).map(|a| a.pid));
        Ok(enumerate_win_windows(target_pid))
    }

    fn capture_app(&mut self, params: CaptureAppParams) -> Result<CaptureResult, DaemonError> {
        let uia = self.uia.as_ref().ok_or_else(|| {
            DaemonError::new("internal", "Windows COM IUIAutomation is not initialized")
        })?;
        let apps = enumerate_win_apps();
        let app = find_matching_app(&apps, params.app_ref.as_ref())
            .cloned()
            .ok_or_else(|| {
                DaemonError::new(
                    "invalid_request",
                    "target app is not running, and no installed application matched the given app_ref.",
                )
            })?;

        let windows = enumerate_win_windows(Some(app.pid));
        let requested_wid = params.app_ref.as_ref().and_then(|r| r.window_id);
        let mut fallback = false;
        let mut win_info = if let Some(wid) = requested_wid {
            if let Some(found) = windows.iter().find(|w| w.window_id == wid).cloned() {
                found
            } else {
                fallback = true;
                windows
                    .into_iter()
                    .next()
                    .ok_or_else(|| DaemonError::new("element_unavailable", "Target app has no open windows"))?
            }
        } else {
            windows
                .into_iter()
                .next()
                .ok_or_else(|| DaemonError::new("element_unavailable", "Target app has no open windows"))?
        };
        win_info.window_id_fallback = fallback;

        let hwnd = HWND(win_info.window_id as usize as *mut c_void);
        let mut frozen = Vec::new();
        let max_elements = params.max_elements.clamp(20, 1200);
        if let Ok(root_el) = unsafe { uia.ElementFromHandle(hwnd) } {
            if let Ok(walker) = unsafe { uia.ControlViewWalker() } {
                collect_uia_subtree(&walker, &root_el, 0, max_elements, &mut frozen);
            }
        }

        let truncated = frozen.len() >= max_elements;
        let elements: Vec<AxElement> = frozen.iter().map(|f| f.meta.clone()).collect();
        let mut tree_text = render_ax_tree(&app, &win_info, &elements);
        append_truncation_note(
            &mut tree_text,
            truncated.then_some("element limit reached; narrow the window or use a screenshot"),
        );
        let fingerprint = compute_fingerprint(&win_info, &elements);

        let mut screenshot = None;
        let mut non_actionable_reason = None;
        if params.include_screenshot {
            match capture_win_window(hwnd, &win_info, params.max_image_edge) {
                Ok(shot) => screenshot = Some(shot),
                Err(reason) => non_actionable_reason = Some(reason),
            }
        }

        let state_id = self.next_state_id();
        let session_id = if params.session_id.is_empty() {
            "default".to_string()
        } else {
            params.session_id
        };

        // 确定性淘汰：按序号淘汰最旧，并保留会话内每个 App 的最新快照（spec §4.8）
        self.snapshots.insert(
            state_id.clone(),
            &session_id,
            app.pid,
            FrozenSnapshot {
                session_id: session_id.clone(),
                app: app.clone(),
                window: win_info.clone(),
                elements: frozen,
            },
        );

        Ok(CaptureResult {
            state_id,
            app,
            window: win_info,
            elements,
            tree_text,
            fingerprint,
            screenshot,
            non_actionable_reason,
            truncated,
        })
    }

    fn click(&mut self, params: ClickParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(params.strategy, params.app_ref.as_ref())?;

        // 第 1 层：后台原生 COM InvokePattern / TogglePattern / SelectionItemPattern
        if params.strategy != ActionStrategy::Event
            && params.mouse_button == MouseButton::Left
            && params.click_count <= 1
            && params.modifiers.trim().is_empty()
        {
            if let ActionTarget::Element { index } = params.target {
                let el = self.resolve_frozen_element(
                    &params.session_id,
                    params.state_id.as_deref(),
                    index,
                )?;
                if try_uia_invoke(&el.handle) {
                    return Ok(());
                }
                if params.strategy == ActionStrategy::A11y {
                    return Err(DaemonError::new(
                        "action_unavailable",
                        format!("Element #{index} does not support UIA Invoke/Toggle/Select pattern"),
                    ));
                }
            }
        }

        let (x, y) = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.target,
        )?;
        send_win_click(x, y, params.mouse_button, params.click_count.max(1))
    }

    fn drag(&mut self, params: DragParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(params.strategy, params.app_ref.as_ref())?;
        let from = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.from_target,
        )?;
        let to = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.to,
        )?;
        send_win_drag(from, to)
    }

    fn scroll(&mut self, params: ScrollParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(params.strategy, params.app_ref.as_ref())?;
        let (x, y) = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.target,
        )?;
        send_win_scroll(x, y, params.scroll_direction, params.scroll_amount)
    }

    fn set_value(&mut self, params: SetValueParams) -> Result<(), DaemonError> {
        if let ActionTarget::Element { index } = params.target {
            let el = self.resolve_frozen_element(
                &params.session_id,
                params.state_id.as_deref(),
                index,
            )?;
            if let Ok(unk) = unsafe { el.handle.GetCurrentPattern(UIA_ValuePatternId) } {
                if let Ok(vp) = unk.cast::<IUIAutomationValuePattern>() {
                    if unsafe { vp.SetValue(&BSTR::from(params.value.as_str())) }.is_ok() {
                        return Ok(());
                    }
                }
            }
            if params.strategy == ActionStrategy::A11y {
                return Err(DaemonError::new(
                    "not_settable",
                    format!("Element #{index} does not support UIA ValuePattern"),
                ));
            }
        }
        // 修复原因：回退路径会发送全局 Ctrl+A / Ctrl+V，目标不在前台时会全选并覆盖用户前台窗口的内容。
        if !self.target_is_frontmost(&params.session_id, params.state_id.as_deref(), params.app_ref.as_ref()) {
            return Err(DaemonError::new(
                "foreground_required",
                "set_value keyboard fallback refused: the target window is not frontmost, so Ctrl+A/Ctrl+V would edit the user's foreground window. Bring it to front or use strategy='a11y'.",
            ));
        }
        if let ActionTarget::Element { index } = params.target {
            let el = self.resolve_frozen_element(&params.session_id, params.state_id.as_deref(), index)?;
            let _ = unsafe { el.handle.SetFocus() };
        }
        let (x, y) = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.target,
        )?;
        send_win_click(x, y, MouseButton::Left, 1)?;
        thread::sleep(Duration::from_millis(30));
        send_win_key_chord("ctrl+a", 1, None)?;
        thread::sleep(Duration::from_millis(20));
        with_preserved_clipboard(&params.value, || send_win_key_chord("ctrl+v", 1, None))
    }

    fn select_text(&mut self, params: SelectTextParams) -> Result<(), DaemonError> {
        let ActionTarget::Element { index } = params.target else {
            return Err(DaemonError::new(
                "not_selectable",
                "select_text requires an accessibility element target",
            ));
        };
        let el = self.resolve_frozen_element(&params.session_id, params.state_id.as_deref(), index)?;
        // 修复原因（v4.2.1）：旧实现忽略 text_range，直接 SetFocus + 全局 Ctrl+A；目标不在前台时
        // 会全选用户前台窗口的内容。优先用 UIA TextPattern 在后台精确选中（spec §4.11）。
        if uia_select_text_range(&el.handle, params.text_range).is_ok() {
            return Ok(());
        }
        // TextPattern 不可用：只有「全选」且目标已在前台时才允许 SetFocus + Ctrl+A 回退。
        if params.text_range.is_none()
            && self.target_is_frontmost(&params.session_id, params.state_id.as_deref(), params.app_ref.as_ref())
        {
            let el = self.resolve_frozen_element(&params.session_id, params.state_id.as_deref(), index)?;
            let _ = unsafe { el.handle.SetFocus() };
            send_win_key_chord("ctrl+a", 1, None)?;
            return Ok(());
        }
        Err(DaemonError::new(
            "not_selectable",
            format!(
                "Element #{index} does not support UIA TextPattern selection{}; refused to send global Ctrl+A to a window that may not be frontmost.",
                if params.text_range.is_some() { " for the requested range" } else { "" }
            ),
        ))
    }

    fn type_text(&mut self, params: TypeParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(params.strategy, params.app_ref.as_ref())?;
        if let Some(target) = &params.target {
            let (x, y) = self.resolve_target_point(
                &params.session_id,
                params.state_id.as_deref(),
                target,
            )?;
            send_win_click(x, y, MouseButton::Left, 1)?;
            thread::sleep(Duration::from_millis(25));
        }
        send_win_unicode_text(&params.text)
    }

    fn key(&mut self, params: KeyParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(params.strategy, params.app_ref.as_ref())?;
        send_win_key_chord(&params.text, params.repeat.max(1), params.hold_seconds)
    }

    fn paste(&mut self, params: PasteParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(ActionStrategy::Event, params.app_ref.as_ref())?;
        with_preserved_clipboard(&params.text, || send_win_key_chord("ctrl+v", 1, None))
    }

    fn perform_action(&mut self, params: PerformActionParams) -> Result<(), DaemonError> {
        if let ActionTarget::Element { index } = params.target {
            let el = self.resolve_frozen_element(
                &params.session_id,
                params.state_id.as_deref(),
                index,
            )?;
            let act = params.action.trim().to_ascii_lowercase();
            let ok = match act.as_str() {
                "press" | "invoke" | "click" => try_uia_invoke(&el.handle),
                "focus" => unsafe { el.handle.SetFocus() }.is_ok(),
                "expand" => unsafe { el.handle.GetCurrentPattern(UIA_ExpandCollapsePatternId) }
                    .ok()
                    .and_then(|u| u.cast::<IUIAutomationExpandCollapsePattern>().ok())
                    .map(|p| unsafe { p.Expand() }.is_ok())
                    .unwrap_or(false),
                "collapse" => unsafe { el.handle.GetCurrentPattern(UIA_ExpandCollapsePatternId) }
                    .ok()
                    .and_then(|u| u.cast::<IUIAutomationExpandCollapsePattern>().ok())
                    .map(|p| unsafe { p.Collapse() }.is_ok())
                    .unwrap_or(false),
                "toggle" => unsafe { el.handle.GetCurrentPattern(UIA_TogglePatternId) }
                    .ok()
                    .and_then(|u| u.cast::<IUIAutomationTogglePattern>().ok())
                    .map(|p| unsafe { p.Toggle() }.is_ok())
                    .unwrap_or(false),
                "select" => unsafe { el.handle.GetCurrentPattern(UIA_SelectionItemPatternId) }
                    .ok()
                    .and_then(|u| u.cast::<IUIAutomationSelectionItemPattern>().ok())
                    .map(|p| unsafe { p.Select() }.is_ok())
                    .unwrap_or(false),
                _ => false,
            };
            if ok {
                return Ok(());
            }
            return Err(DaemonError::new(
                "action_unavailable",
                format!("Element #{index} failed UIA action '{}'", params.action),
            ));
        }
        Err(DaemonError::new(
            "action_unavailable",
            "perform_action requires an accessibility element target",
        ))
    }

    fn release_session(&mut self, session_id: &str) {
        self.snapshots.release_session(session_id);
    }
}

// ─────────────────────────── Windows Win32 / UIA 辅助实现 ───────────────────────────

struct RawWinRow {
    hwnd: HWND,
    pid: u32,
    title: String,
    bounds: [i32; 4],
    foreground: bool,
}

unsafe extern "system" fn enum_windows_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if !IsWindowVisible(hwnd).as_bool() {
        return BOOL(1);
    }
    let len = GetWindowTextLengthW(hwnd);
    let mut title_buf = vec![0u16; (len + 1) as usize];
    let title = if len > 0 {
        let copied = GetWindowTextW(hwnd, &mut title_buf);
        String::from_utf16_lossy(&title_buf[..copied as usize])
    } else {
        String::new()
    };
    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err() {
        return BOOL(1);
    }
    let w = rect.right - rect.left;
    let h = rect.bottom - rect.top;
    if w <= 1 || h <= 1 {
        return BOOL(1);
    }
    let mut pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == 0 {
        return BOOL(1);
    }
    let fg = GetForegroundWindow() == hwnd;
    let list = &mut *(lparam.0 as *mut Vec<RawWinRow>);
    list.push(RawWinRow {
        hwnd,
        pid,
        title,
        bounds: [rect.left, rect.top, w, h],
        foreground: fg,
    });
    BOOL(1)
}

fn collect_raw_windows() -> Vec<RawWinRow> {
    let mut list: Vec<RawWinRow> = Vec::new();
    unsafe {
        let _ = EnumWindows(
            Some(enum_windows_proc),
            LPARAM(&mut list as *mut Vec<RawWinRow> as isize),
        );
    }
    list
}

fn process_name_for_pid(pid: u32) -> Option<String> {
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()? };
    let mut buf = vec![0u16; 512];
    let mut size = buf.len() as u32;
    let ok = unsafe {
        QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_FORMAT(0),
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut size,
        )
        .is_ok()
    };
    if !ok || size == 0 {
        return None;
    }
    let full = String::from_utf16_lossy(&buf[..size as usize]);
    Path::new(&full)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::to_string)
}

fn enumerate_win_apps() -> Vec<AppInfo> {
    let rows = collect_raw_windows();
    let mut by_pid: HashMap<u32, AppInfo> = HashMap::new();
    for row in rows {
        if row.title.trim().is_empty() {
            continue;
        }
        let entry = by_pid.entry(row.pid).or_insert_with(|| {
            let proc_name = process_name_for_pid(row.pid);
            AppInfo {
                pid: row.pid,
                name: proc_name.clone().or_else(|| Some(row.title.clone())),
                bundle_id: proc_name,
                active: row.foreground,
            }
        });
        if row.foreground {
            entry.active = true;
        }
    }
    by_pid.into_values().collect()
}

fn enumerate_win_windows(filter_pid: Option<u32>) -> Vec<WindowInfo> {
    let rows = collect_raw_windows();
    let mut out = Vec::new();
    for row in rows {
        if let Some(want) = filter_pid {
            if row.pid != want {
                continue;
            }
        }
        let idx = out.len();
        out.push(WindowInfo {
            index: idx,
            window_id: row.hwnd.0 as usize as u64,
            pid: row.pid,
            title: if row.title.is_empty() {
                None
            } else {
                Some(row.title)
            },
            subrole: None,
            text_preview: None,
            bounds: row.bounds,
            main: idx == 0 || row.foreground,
            focused: row.foreground,
            onscreen: true,
            window_id_fallback: false,
        });
    }
    out
}

fn uia_control_kind(el: &IUIAutomationElement) -> String {
    let Ok(ct) = (unsafe { el.CurrentControlType() }) else {
        return "unknown".into();
    };
    match ct {
        UIA_ButtonControlTypeId => "button".into(),
        UIA_EditControlTypeId => "textfield".into(),
        UIA_DocumentControlTypeId => "textarea".into(),
        UIA_CheckBoxControlTypeId => "checkbox".into(),
        UIA_RadioButtonControlTypeId => "radiobutton".into(),
        UIA_ComboBoxControlTypeId => "combobox".into(),
        UIA_MenuItemControlTypeId => "menuitem".into(),
        UIA_HyperlinkControlTypeId => "link".into(),
        UIA_TabItemControlTypeId => "tab".into(),
        UIA_TextControlTypeId => "statictext".into(),
        UIA_ListItemControlTypeId => "listitem".into(),
        UIA_TreeItemControlTypeId => "treeitem".into(),
        UIA_DataItemControlTypeId => "cell".into(),
        UIA_SliderControlTypeId => "slider".into(),
        UIA_SpinnerControlTypeId => "spinbutton".into(),
        _ => "element".into(),
    }
}

fn collect_uia_subtree(
    walker: &IUIAutomationTreeWalker,
    node: &IUIAutomationElement,
    depth: usize,
    max_elements: usize,
    out: &mut Vec<FrozenElement>,
) {
    if out.len() >= max_elements || depth > 16 {
        return;
    }

    let kind = uia_control_kind(node);
    let title = unsafe { node.CurrentName() }
        .ok()
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty());
    let value = unsafe { node.GetCurrentPattern(UIA_ValuePatternId) }
        .ok()
        .and_then(|u| u.cast::<IUIAutomationValuePattern>().ok())
        .and_then(|vp| unsafe { vp.CurrentValue() }.ok())
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty());
    let enabled = unsafe { node.CurrentIsEnabled() }.map(bool::from).unwrap_or(true);
    let focused = unsafe { node.CurrentHasKeyboardFocus() }
        .map(bool::from)
        .unwrap_or(false);
    let bounds = unsafe { node.CurrentBoundingRectangle() }
        .map(|r| Bounds {
            x: r.left,
            y: r.top,
            width: (r.right - r.left).max(0),
            height: (r.bottom - r.top).max(0),
        })
        .unwrap_or(Bounds {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
        });

    let mut actions = Vec::new();
    if unsafe { node.GetCurrentPattern(UIA_InvokePatternId) }.is_ok() {
        actions.push("Press".into());
    }
    if unsafe { node.GetCurrentPattern(UIA_TogglePatternId) }.is_ok() {
        actions.push("Toggle".into());
    }
    if unsafe { node.GetCurrentPattern(UIA_ExpandCollapsePatternId) }.is_ok() {
        actions.push("Expand".into());
        actions.push("Collapse".into());
    }
    if unsafe { node.GetCurrentPattern(UIA_SelectionItemPatternId) }.is_ok() {
        actions.push("Select".into());
    }
    let settable = unsafe { node.GetCurrentPattern(UIA_ValuePatternId) }.is_ok();

    let has_content = title.is_some() || value.is_some();
    let has_bounds = bounds.width > 0 && bounds.height > 0;
    let emitted = depth > 0
        && has_bounds
        && (is_interactive_kind(&kind) || has_content || !actions.is_empty() || settable);

    if emitted {
        let idx = out.len();
        out.push(FrozenElement {
            handle: node.clone(),
            meta: AxElement {
                index: idx,
                kind,
                title,
                value,
                description: None,
                actions,
                bounds,
                depth,
                focused,
                enabled,
                settable,
                selectable: settable,
            },
        });
    }

    // 根节点 (depth == 0) 本身不输出，但其直接子节点深度必须从 1 开始；中间被剪枝的容器才保持当前缩进深度
    let next_depth = if depth == 0 || emitted { depth + 1 } else { depth };
    let mut child = unsafe { walker.GetFirstChildElement(node).ok() };
    while let Some(curr) = child {
        if out.len() >= max_elements {
            break;
        }
        collect_uia_subtree(walker, &curr, next_depth, max_elements, out);
        child = unsafe { walker.GetNextSiblingElement(&curr).ok() };
    }
}

/// 用 UIA TextPattern 在后台选中文本：`text_range=[start,len]`（字符单位）或整个文档。
fn uia_select_text_range(el: &IUIAutomationElement, text_range: Option<[usize; 2]>) -> Result<(), String> {
    let pattern: IUIAutomationTextPattern = unsafe { el.GetCurrentPatternAs(UIA_TextPatternId) }
        .map_err(|e| format!("TextPattern unavailable: {e}"))?;
    let range = unsafe { pattern.DocumentRange() }.map_err(|e| e.to_string())?;
    if let Some([start, len]) = text_range {
        let start = i32::try_from(start).map_err(|_| "text_range start too large".to_string())?;
        let len = i32::try_from(len).map_err(|_| "text_range length too large".to_string())?;
        // 先把 End 收拢到 Start，再分别把 Start/End 向后移动 start 与 start+len 个字符
        unsafe {
            range
                .MoveEndpointByRange(TextPatternRangeEndpoint_End, &range, TextPatternRangeEndpoint_Start)
                .map_err(|e| e.to_string())?;
            let moved_start = range
                .MoveEndpointByUnit(TextPatternRangeEndpoint_Start, TextUnit_Character, start)
                .map_err(|e| e.to_string())?;
            let moved_end = range
                .MoveEndpointByUnit(TextPatternRangeEndpoint_End, TextUnit_Character, start + len)
                .map_err(|e| e.to_string())?;
            if moved_start != start || moved_end != start + len {
                return Err(format!(
                    "text_range [{start}, {len}] is outside the element text (moved {moved_start}/{moved_end})"
                ));
            }
        }
    }
    unsafe { range.Select() }.map_err(|e| e.to_string())
}

fn try_uia_invoke(el: &IUIAutomationElement) -> bool {
    if let Ok(u) = unsafe { el.GetCurrentPattern(UIA_InvokePatternId) } {
        if let Ok(p) = u.cast::<IUIAutomationInvokePattern>() {
            if unsafe { p.Invoke() }.is_ok() {
                return true;
            }
        }
    }
    if let Ok(u) = unsafe { el.GetCurrentPattern(UIA_TogglePatternId) } {
        if let Ok(p) = u.cast::<IUIAutomationTogglePattern>() {
            if unsafe { p.Toggle() }.is_ok() {
                return true;
            }
        }
    }
    if let Ok(u) = unsafe { el.GetCurrentPattern(UIA_SelectionItemPatternId) } {
        if let Ok(p) = u.cast::<IUIAutomationSelectionItemPattern>() {
            if unsafe { p.Select() }.is_ok() {
                return true;
            }
        }
    }
    false
}

fn capture_win_window(
    hwnd: HWND,
    window: &WindowInfo,
    max_edge: u32,
) -> Result<ScreenshotPayload, String> {
    let [wx, wy, ww, wh] = window.bounds;
    if ww <= 0 || wh <= 0 {
        return Err("window_bounds_empty".into());
    }
    unsafe {
        let screen_dc = GetDC(HWND(std::ptr::null_mut()));
        let mem_dc = CreateCompatibleDC(screen_dc);
        let bmp = CreateCompatibleBitmap(screen_dc, ww, wh);
        let old = SelectObject(mem_dc, bmp);

        // 优先 PrintWindow(PW_RENDERFULLCONTENT) 后台无遮挡抓帧，失败再 BitBlt
        let ok_pw = PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT_FLAG).as_bool();
        if !ok_pw {
            let _ = BitBlt(mem_dc, 0, 0, ww, wh, screen_dc, wx, wy, SRCCOPY);
        }

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: ww,
                biHeight: -wh, // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bgra = vec![0u8; (ww * wh * 4) as usize];
        let lines = GetDIBits(
            mem_dc,
            bmp,
            0,
            wh as u32,
            Some(bgra.as_mut_ptr() as *mut c_void),
            &mut bmi,
            DIB_RGB_COLORS,
        );

        SelectObject(mem_dc, old);
        let _ = DeleteObject(bmp);
        let _ = DeleteDC(mem_dc);
        ReleaseDC(HWND(std::ptr::null_mut()), screen_dc);

        if lines == 0 {
            return Err("get_dibits_failed".into());
        }
        let mut rgba = vec![0u8; bgra.len()];
        for i in 0..(ww * wh) as usize {
            let s = i * 4;
            rgba[s] = bgra[s + 2];
            rgba[s + 1] = bgra[s + 1];
            rgba[s + 2] = bgra[s];
            rgba[s + 3] = 255;
        }
        encode_rgba_screenshot(
            rgba,
            ww as u32,
            wh as u32,
            wx as f64,
            wy as f64,
            ww as f64,
            wh as f64,
            max_edge,
        )
        .map_err(|e| e.message)
    }
}

fn to_virtual_desktop_coord(x: f64, y: f64) -> (i32, i32) {
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN) as f64;
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN) as f64;
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1) as f64;
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1) as f64;
        let nx = (((x - vx) * 65535.0) / vw).round() as i32;
        let ny = (((y - vy) * 65535.0) / vh).round() as i32;
        (nx, ny)
    }
}

fn mouse_input(dx: i32, dy: i32, data: u32, flags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send_win_click(x: f64, y: f64, button: MouseButton, click_count: u32) -> Result<(), DaemonError> {
    let (nx, ny) = to_virtual_desktop_coord(x, y);
    let (down, up) = match button {
        MouseButton::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        MouseButton::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        MouseButton::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
    };
    let move_in = mouse_input(nx, ny, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK);
    unsafe {
        SendInput(&[move_in], std::mem::size_of::<INPUT>() as i32);
    }
    for i in 0..click_count {
        let inputs = [mouse_input(0, 0, 0, down), mouse_input(0, 0, 0, up)];
        unsafe {
            SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        }
        if i + 1 < click_count {
            thread::sleep(Duration::from_millis(25));
        }
    }
    Ok(())
}

fn send_win_drag(from: (f64, f64), to: (f64, f64)) -> Result<(), DaemonError> {
    let (fx, fy) = to_virtual_desktop_coord(from.0, from.1);
    unsafe {
        SendInput(
            &[
                mouse_input(fx, fy, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK),
                mouse_input(0, 0, 0, MOUSEEVENTF_LEFTDOWN),
            ],
            std::mem::size_of::<INPUT>() as i32,
        );
    }
    thread::sleep(Duration::from_millis(30));
    for step in 1..=10 {
        let t = step as f64 / 10.0;
        let (nx, ny) = to_virtual_desktop_coord(from.0 + (to.0 - from.0) * t, from.1 + (to.1 - from.1) * t);
        unsafe {
            SendInput(
                &[mouse_input(nx, ny, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)],
                std::mem::size_of::<INPUT>() as i32,
            );
        }
        thread::sleep(Duration::from_millis(12));
    }
    unsafe {
        SendInput(&[mouse_input(0, 0, 0, MOUSEEVENTF_LEFTUP)], std::mem::size_of::<INPUT>() as i32);
    }
    Ok(())
}

fn send_win_scroll(x: f64, y: f64, dir: ScrollDirection, pages: f64) -> Result<(), DaemonError> {
    let (nx, ny) = to_virtual_desktop_coord(x, y);
    let delta = ((pages.clamp(0.1, 100.0) * 3.0).round() as i32) * 120;
    let (flag, amount) = match dir {
        ScrollDirection::Up => (MOUSEEVENTF_WHEEL, delta as u32),
        ScrollDirection::Down => (MOUSEEVENTF_WHEEL, (-delta) as u32),
        ScrollDirection::Right => (MOUSEEVENTF_HWHEEL, delta as u32),
        ScrollDirection::Left => (MOUSEEVENTF_HWHEEL, (-delta) as u32),
    };
    let inputs = [
        mouse_input(nx, ny, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK),
        mouse_input(0, 0, amount, flag),
    ];
    unsafe {
        SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
    }
    Ok(())
}

fn send_win_unicode_text(text: &str) -> Result<(), DaemonError> {
    let mut inputs = Vec::with_capacity(text.len() * 2);
    for code_unit in text.encode_utf16() {
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(0),
                    wScan: code_unit,
                    dwFlags: KEYEVENTF_UNICODE,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        });
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(0),
                    wScan: code_unit,
                    dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        });
    }
    if !inputs.is_empty() {
        unsafe {
            SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        }
    }
    Ok(())
}

fn vk_input(vk: VIRTUAL_KEY, key_up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if key_up { KEYEVENTF_KEYUP } else { Default::default() },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send_win_key_chord(
    chord: &str,
    repeat: u32,
    hold_seconds: Option<f64>,
) -> Result<(), DaemonError> {
    let (mods, main) = parse_key_chord(chord);
    let mod_vks: Vec<VIRTUAL_KEY> = mods
        .iter()
        .filter_map(|m| match m.as_str() {
            "ctrl" => Some(VK_CONTROL),
            "alt" => Some(VK_MENU),
            "shift" => Some(VK_SHIFT),
            "cmd" | "win" | "super" => Some(VK_LWIN),
            _ => None,
        })
        .collect();
    let main_vk = win_vk(&main).ok_or_else(|| {
        DaemonError::new("invalid_request", format!("Unsupported Windows key token: '{main}'"))
    })?;
    // hold_seconds 统一校验 (0, 10]，非法值拒绝而不是静默截断（spec §4.9）
    let hold = crate::platform::linux_support::normalize_hold_seconds(hold_seconds)
        .map_err(|msg| DaemonError::new("invalid_request", msg))?;

    for i in 0..repeat {
        let mut down: Vec<INPUT> = mod_vks.iter().map(|vk| vk_input(*vk, false)).collect();
        down.push(vk_input(main_vk, false));
        unsafe {
            SendInput(&down, std::mem::size_of::<INPUT>() as i32);
        }
        if let Some(d) = hold {
            thread::sleep(d);
        }
        let mut up = vec![vk_input(main_vk, true)];
        for vk in mod_vks.iter().rev() {
            up.push(vk_input(*vk, true));
        }
        unsafe {
            SendInput(&up, std::mem::size_of::<INPUT>() as i32);
        }
        if i + 1 < repeat {
            thread::sleep(Duration::from_millis(20));
        }
    }
    Ok(())
}

fn win_vk(key: &str) -> Option<VIRTUAL_KEY> {
    if key.len() == 1 {
        let b = key.as_bytes()[0].to_ascii_uppercase();
        if b.is_ascii_alphanumeric() {
            return Some(VIRTUAL_KEY(b as u16));
        }
    }
    Some(match key {
        "return" | "enter" => VK_RETURN,
        "esc" | "escape" => VK_ESCAPE,
        "tab" => VK_TAB,
        "space" => VK_SPACE,
        "backspace" => VK_BACK,
        "delete" | "forward_delete" => VK_DELETE,
        "up" => VK_UP,
        "down" => VK_DOWN,
        "left" => VK_LEFT,
        "right" => VK_RIGHT,
        "home" => VK_HOME,
        "end" => VK_END,
        "pageup" => VK_PRIOR,
        "pagedown" => VK_NEXT,
        "f1" => VK_F1,
        "f2" => VK_F2,
        "f3" => VK_F3,
        "f4" => VK_F4,
        "f5" => VK_F5,
        "f6" => VK_F6,
        "f7" => VK_F7,
        "f8" => VK_F8,
        "f9" => VK_F9,
        "f10" => VK_F10,
        "f11" => VK_F11,
        "f12" => VK_F12,
        _ => return None,
    })
}
