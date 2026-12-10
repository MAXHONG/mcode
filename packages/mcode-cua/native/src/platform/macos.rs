#![allow(non_upper_case_globals, non_snake_case, dead_code)]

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
use core_foundation::array::CFArray;
use core_foundation::base::{CFRelease, CFRetain, CFType, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_graphics::display::{
    kCGNullWindowID, kCGWindowImageBoundsIgnoreFraming, kCGWindowListOptionIncludingWindow,
    kCGWindowListOptionOnScreenOnly, CGDisplay, CGPoint, CGRect, CGSize,
    CGWindowListCopyWindowInfo, CGWindowListCreateImage,
};
use core_graphics::event::{
    CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, EventField,
};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::image::CGImage;
use foreign_types_shared::ForeignType;
use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace};
use std::ffi::c_void;
use std::process::Command;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

// ─────────────────────────── ApplicationServices AXUIElement FFI ───────────────────────────

type AXUIElementRef = *mut c_void;
type AXValueRef = *mut c_void;
type AXError = i32;

const kAXErrorSuccess: AXError = 0;
const kAXValueTypeCGPoint: i32 = 1;
const kAXValueTypeCGSize: i32 = 2;
const kAXValueTypeCGRect: i32 = 3;
const kAXValueTypeCFRange: i32 = 4;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct CFRange {
    location: isize,
    length: isize,
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFTypeRef,
        value: *mut CFTypeRef,
    ) -> AXError;
    fn AXUIElementIsAttributeSettable(
        element: AXUIElementRef,
        attribute: CFTypeRef,
        settable: *mut bool,
    ) -> AXError;
    fn AXUIElementSetAttributeValue(
        element: AXUIElementRef,
        attribute: CFTypeRef,
        value: CFTypeRef,
    ) -> AXError;
    fn AXUIElementCopyActionNames(element: AXUIElementRef, names: *mut CFTypeRef) -> AXError;
    fn AXUIElementPerformAction(element: AXUIElementRef, action: CFTypeRef) -> AXError;
    fn AXValueGetValue(value: AXValueRef, value_type: i32, value_ptr: *mut c_void) -> bool;
    fn AXValueCreate(value_type: i32, value_ptr: *const c_void) -> AXValueRef;
    fn _AXUIElementGetWindow(element: AXUIElementRef, window_id: *mut u32) -> AXError;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGEventCreateScrollWheelEvent(
        source: *mut c_void,
        units: u32,
        wheel_count: u32,
        wheel1: i32,
        wheel2: i32,
    ) -> *mut c_void;
    fn CGEventPost(tap: u32, event: *mut c_void);
    fn CGEventKeyboardSetUnicodeString(
        event: *mut c_void,
        string_length: usize,
        unicode_string: *const u16,
    );
    fn CGImageGetWidth(image: *mut c_void) -> usize;
    fn CGImageGetHeight(image: *mut c_void) -> usize;
    fn CGImageGetBytesPerRow(image: *mut c_void) -> usize;
    fn CGImageGetBitsPerPixel(image: *mut c_void) -> usize;
    fn CGImageGetDataProvider(image: *mut c_void) -> *mut c_void;
    fn CGDataProviderCopyData(provider: *mut c_void) -> CFTypeRef;
    fn CFDataGetBytePtr(the_data: CFTypeRef) -> *const u8;
    fn CFDataGetLength(the_data: CFTypeRef) -> isize;
}

struct OwnedAxElement(AXUIElementRef);

impl OwnedAxElement {
    unsafe fn from_create(ptr: AXUIElementRef) -> Option<Self> {
        if ptr.is_null() {
            None
        } else {
            Some(Self(ptr))
        }
    }

    unsafe fn from_borrowed(ptr: AXUIElementRef) -> Option<Self> {
        if ptr.is_null() {
            None
        } else {
            CFRetain(ptr as CFTypeRef);
            Some(Self(ptr))
        }
    }

    fn as_ptr(&self) -> AXUIElementRef {
        self.0
    }
}

impl Drop for OwnedAxElement {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0 as CFTypeRef) };
        }
    }
}

struct FrozenElement {
    handle: OwnedAxElement,
    meta: AxElement,
}

struct FrozenSnapshot {
    session_id: String,
    app: AppInfo,
    window: WindowInfo,
    elements: Vec<FrozenElement>,
}

pub struct MacOsPlatform {
    snapshots: SnapshotStore<FrozenSnapshot>,
    seq: u64,
}

impl MacOsPlatform {
    pub fn new() -> Self {
        Self {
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
        format!("mac-state-{}-{ts:x}", self.seq)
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
                format!("Element index {index} is out of bounds (total {}).", snap.elements.len()),
            )
        })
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
        let apps = list_running_apps();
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

    /// 键盘回退（全局 cmd+a / cmd+v）前的前台校验：没有 app_ref 时无法确认目标，同样拒绝。
    fn assert_target_frontmost_for_keyboard_fallback(
        &self,
        app_ref: Option<&AppRef>,
        action: &str,
    ) -> Result<(), DaemonError> {
        let apps = list_running_apps();
        let target = app_ref.and_then(|r| find_matching_app(&apps, Some(r)));
        match target {
            Some(t) if is_app_frontmost(&apps, t.pid) => Ok(()),
            _ => Err(DaemonError::new(
                "foreground_required",
                format!(
                    "{action} keyboard fallback refused: the target app is not frontmost (or app_ref was not given), so global shortcuts would edit the user's foreground window. Bring the app to front or use strategy='a11y'."
                ),
            )),
        }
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
                // 优先重新实时读取该冻结句柄的最新屏幕坐标，防止控件微移点歪
                if let Some(live) = read_element_bounds(el.handle.as_ptr()) {
                    if live.width > 0 && live.height > 0 {
                        return Ok((
                            live.x as f64 + live.width as f64 / 2.0,
                            live.y as f64 + live.height as f64 / 2.0,
                        ));
                    }
                }
                let b = &el.meta.bounds;
                Ok((b.x as f64 + b.width as f64 / 2.0, b.y as f64 + b.height as f64 / 2.0))
            }
        }
    }
}

impl NativePlatform for MacOsPlatform {
    fn health(&mut self) -> Result<HealthResult, DaemonError> {
        let ax_ok = unsafe { AXIsProcessTrusted() };
        let scr_ok = unsafe { CGPreflightScreenCaptureAccess() };
        Ok(HealthResult {
            version: DAEMON_VERSION.to_string(),
            platform: "darwin".to_string(),
            backend: "mcode-native-macos-ax-cg".to_string(),
            ready: ax_ok,
            accessibility: if ax_ok { "granted" } else { "denied" }.to_string(),
            screen_recording: if scr_ok { "granted" } else { "denied" }.to_string(),
            capabilities: vec![
                "ax_tree".into(),
                "frozen_handles".into(),
                "background_actions".into(),
                "window_capture".into(),
                "hid_events".into(),
                "clipboard_preserve".into(),
            ],
            message: if ax_ok {
                None
            } else {
                Some("Grant Accessibility permission to Mcode in System Settings → Privacy & Security → Accessibility.".into())
            },
        })
    }

    fn request_access(&mut self) -> Result<HealthResult, DaemonError> {
        unsafe {
            let key = CFString::new("AXTrustedCheckOptionPrompt");
            let val = CFBoolean::true_value();
            let dict = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), val.as_CFType())]);
            let _ = AXIsProcessTrustedWithOptions(dict.as_concrete_TypeRef() as CFTypeRef);
            if !CGPreflightScreenCaptureAccess() {
                let _ = CGRequestScreenCaptureAccess();
            }
        }
        self.health()
    }

    fn list_apps(&mut self) -> Result<Vec<AppInfo>, DaemonError> {
        Ok(list_running_apps())
    }

    fn list_windows(&mut self, app_ref: Option<&AppRef>) -> Result<Vec<WindowInfo>, DaemonError> {
        let apps = list_running_apps();
        let target_pid = app_ref
            .and_then(|r| find_matching_app(&apps, Some(r)).map(|a| a.pid));
        Ok(collect_windows_for_pid(target_pid))
    }

    fn capture_app(&mut self, params: CaptureAppParams) -> Result<CaptureResult, DaemonError> {
        let ax_ok = unsafe { AXIsProcessTrusted() };
        if !ax_ok {
            return Err(DaemonError::new(
                "permission_denied",
                "Accessibility permission is not granted. Enable Mcode in System Settings → Privacy & Security → Accessibility.",
            ));
        }

        let mut apps = list_running_apps();
        let mut target_app = find_matching_app(&apps, params.app_ref.as_ref()).cloned();

        // 若目标应用未运行，透明后台启动一次再重试解析（不抢用户焦点）
        if target_app.is_none() {
            if let Some(ref r) = params.app_ref {
                if try_background_launch(r) {
                    for _ in 0..15 {
                        thread::sleep(Duration::from_millis(180));
                        apps = list_running_apps();
                        if let Some(found) = find_matching_app(&apps, Some(r)).cloned() {
                            target_app = Some(found);
                            break;
                        }
                    }
                }
            }
        }

        let app = target_app.ok_or_else(|| {
            DaemonError::new(
                "invalid_request",
                "target app is not running, and no installed application matched the given app_ref.",
            )
        })?;

        let app_ax = unsafe { OwnedAxElement::from_create(AXUIElementCreateApplication(app.pid as i32)) }
            .ok_or_else(|| DaemonError::new("internal", "Failed to create AXUIElement for application"))?;

        // 开启 Chromium / Electron / WebKit 应用的完整无障碍树暴露（AXManualAccessibility + AXEnhancedUserInterface）
        enable_app_accessibility(app_ax.as_ptr());

        let requested_wid = params.app_ref.as_ref().and_then(|r| r.window_id);
        let (window_ax, window_info) = resolve_target_window(&app_ax, app.pid, requested_wid)?;

        let mut frozen = Vec::new();
        let max_elements = params.max_elements.clamp(20, 1200);
        if let Some(win_ax) = window_ax {
            collect_ax_subtree(&win_ax, 0, max_elements, &mut frozen);
        }
        let truncated = frozen.len() >= max_elements;

        let elements: Vec<AxElement> = frozen.iter().map(|f| f.meta.clone()).collect();
        let mut tree_text = render_ax_tree(&app, &window_info, &elements);
        append_truncation_note(
            &mut tree_text,
            truncated.then_some("element limit reached; narrow the window or use a screenshot"),
        );
        let fingerprint = compute_fingerprint(&window_info, &elements);

        let mut screenshot: Option<ScreenshotPayload> = None;
        let mut non_actionable_reason: Option<String> = None;
        if params.include_screenshot {
            match capture_window_screenshot(&window_info, params.max_image_edge) {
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
                window: window_info.clone(),
                elements: frozen,
            },
        );

        Ok(CaptureResult {
            state_id,
            app,
            window: window_info,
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

        // 四层操控阶梯第 1 层：后台原生语义 AXPress（左键单击无修饰键时优先执行，绝不抢用户焦点）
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
                let ax_action = if el.meta.actions.iter().any(|a| a.eq_ignore_ascii_case("Press")) {
                    Some("AXPress")
                } else if el.meta.actions.iter().any(|a| a.eq_ignore_ascii_case("Confirm")) {
                    Some("AXConfirm")
                } else if el.meta.actions.iter().any(|a| a.eq_ignore_ascii_case("Open")) {
                    Some("AXOpen")
                } else {
                    None
                };
                if let Some(action_name) = ax_action {
                    if perform_ax_action(el.handle.as_ptr(), action_name).is_ok() {
                        return Ok(());
                    }
                }
                if params.strategy == ActionStrategy::A11y {
                    return Err(DaemonError::new(
                        "action_unavailable",
                        format!("Element #{index} did not accept native AXPress action"),
                    ));
                }
            }
        }

        // 第 4 层：原生 CGEvent HID 精确点击
        let (x, y) = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.target,
        )?;
        let flags = modifiers_to_cg_flags(&params.modifiers);
        post_mouse_click(x, y, params.mouse_button, params.click_count.max(1), flags)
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
        let flags = modifiers_to_cg_flags(&params.modifiers);
        post_mouse_drag(from, to, flags)
    }

    fn scroll(&mut self, params: ScrollParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(params.strategy, params.app_ref.as_ref())?;
        let (x, y) = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.target,
        )?;
        let lines = (params.scroll_amount.clamp(0.1, 100.0) * 6.0).round() as i32;
        let (dy, dx) = match params.scroll_direction {
            ScrollDirection::Up => (lines, 0),
            ScrollDirection::Down => (-lines, 0),
            ScrollDirection::Left => (0, lines),
            ScrollDirection::Right => (0, -lines),
        };
        post_scroll(x, y, dy, dx)
    }

    fn set_value(&mut self, params: SetValueParams) -> Result<(), DaemonError> {
        if let ActionTarget::Element { index } = params.target {
            let el = self.resolve_frozen_element(
                &params.session_id,
                params.state_id.as_deref(),
                index,
            )?;
            // 第 2 层：原生后台直写 AXValue（不抢焦点、不污染剪贴板）
            let cf_val = CFString::new(&params.value);
            let attr = CFString::new("AXValue");
            let err = unsafe {
                AXUIElementSetAttributeValue(
                    el.handle.as_ptr(),
                    attr.as_concrete_TypeRef() as CFTypeRef,
                    cf_val.as_concrete_TypeRef() as CFTypeRef,
                )
            };
            if err == kAXErrorSuccess {
                return Ok(());
            }
            if params.strategy == ActionStrategy::A11y {
                return Err(DaemonError::new(
                    "not_settable",
                    format!("Element #{index} refused AXValue write (AXError={err})"),
                ));
            }
            // auto 回退会发送全局 cmd+a / cmd+v：目标不在前台时这些按键会落到用户当前前台窗口，
            // 必须拒绝而不是误改用户内容（spec §4.11）。
            self.assert_target_frontmost_for_keyboard_fallback(params.app_ref.as_ref(), "set_value")?;
            // auto 回退：先设焦点，再全选并无痕粘贴
            let focus_attr = CFString::new("AXFocused");
            let _ = unsafe {
                AXUIElementSetAttributeValue(
                    el.handle.as_ptr(),
                    focus_attr.as_concrete_TypeRef() as CFTypeRef,
                    CFBoolean::true_value().as_concrete_TypeRef() as CFTypeRef,
                )
            };
            let (x, y) = self.resolve_target_point(
                &params.session_id,
                params.state_id.as_deref(),
                &params.target,
            )?;
            let _ = post_mouse_click(x, y, MouseButton::Left, 1, CGEventFlags::CGEventFlagNull);
            thread::sleep(Duration::from_millis(30));
            post_key_chord("cmd+a", 1, None)?;
            thread::sleep(Duration::from_millis(20));
            return with_preserved_clipboard(&params.value, || post_key_chord("cmd+v", 1, None));
        }

        self.assert_target_frontmost_for_keyboard_fallback(params.app_ref.as_ref(), "set_value")?;
        let (x, y) = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.target,
        )?;
        post_mouse_click(x, y, MouseButton::Left, 1, CGEventFlags::CGEventFlagNull)?;
        thread::sleep(Duration::from_millis(30));
        post_key_chord("cmd+a", 1, None)?;
        thread::sleep(Duration::from_millis(20));
        with_preserved_clipboard(&params.value, || post_key_chord("cmd+v", 1, None))
    }

    fn select_text(&mut self, params: SelectTextParams) -> Result<(), DaemonError> {
        if let ActionTarget::Element { index } = params.target {
            let el = self.resolve_frozen_element(
                &params.session_id,
                params.state_id.as_deref(),
                index,
            )?;
            let range = if let Some([start, len]) = params.text_range {
                CFRange {
                    location: start as isize,
                    length: len as isize,
                }
            } else {
                let len = el
                    .meta
                    .value
                    .as_deref()
                    .map(|v| v.encode_utf16().count())
                    .unwrap_or(0);
                CFRange {
                    location: 0,
                    length: len as isize,
                }
            };
            let ax_val = unsafe {
                AXValueCreate(
                    kAXValueTypeCFRange,
                    (&range as *const CFRange) as *const c_void,
                )
            };
            if !ax_val.is_null() {
                let attr = CFString::new("AXSelectedTextRange");
                let err = unsafe {
                    AXUIElementSetAttributeValue(
                        el.handle.as_ptr(),
                        attr.as_concrete_TypeRef() as CFTypeRef,
                        ax_val as CFTypeRef,
                    )
                };
                unsafe { CFRelease(ax_val as CFTypeRef) };
                if err == kAXErrorSuccess {
                    return Ok(());
                }
            }
            return Err(DaemonError::new(
                "not_selectable",
                format!("Element #{index} does not support AXSelectedTextRange"),
            ));
        }
        Err(DaemonError::new(
            "not_selectable",
            "select_text requires an accessibility element target",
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
            post_mouse_click(x, y, MouseButton::Left, 1, CGEventFlags::CGEventFlagNull)?;
            thread::sleep(Duration::from_millis(25));
        }
        post_unicode_text(&params.text)
    }

    fn key(&mut self, params: KeyParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(params.strategy, params.app_ref.as_ref())?;
        post_key_chord(&params.text, params.repeat.max(1), params.hold_seconds)
    }

    fn paste(&mut self, params: PasteParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(ActionStrategy::Event, params.app_ref.as_ref())?;
        with_preserved_clipboard(&params.text, || post_key_chord("cmd+v", 1, None))
    }

    fn perform_action(&mut self, params: PerformActionParams) -> Result<(), DaemonError> {
        if let ActionTarget::Element { index } = params.target {
            let el = self.resolve_frozen_element(
                &params.session_id,
                params.state_id.as_deref(),
                index,
            )?;
            let ax_name = normalize_macos_action_name(&params.action);
            if perform_ax_action(el.handle.as_ptr(), &ax_name).is_ok() {
                return Ok(());
            }
            return Err(DaemonError::new(
                "action_unavailable",
                format!(
                    "Element #{index} failed action '{}' (mapped to '{ax_name}')",
                    params.action
                ),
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

// ─────────────────────────── macOS 辅助实现 ───────────────────────────

fn list_running_apps() -> Vec<AppInfo> {
    let workspace = NSWorkspace::sharedWorkspace();
    let running = workspace.runningApplications();
    let mut apps = Vec::new();
    for i in 0..running.count() {
        let app: objc2::rc::Retained<NSRunningApplication> = running.objectAtIndex(i);
        let policy = app.activationPolicy();
        if policy == NSApplicationActivationPolicy::Prohibited {
            continue;
        }
        let pid = app.processIdentifier();
        if pid <= 0 {
            continue;
        }
        let name = app.localizedName().map(|s| s.to_string());
        let bundle_id = app.bundleIdentifier().map(|s| s.to_string());
        let active = app.isActive();
        apps.push(AppInfo {
            pid: pid as u32,
            name,
            bundle_id,
            active,
        });
    }
    apps
}

fn try_background_launch(app_ref: &AppRef) -> bool {
    let mut cmd = Command::new("open");
    cmd.arg("-g"); // 后台启动，绝不抢用户焦点
    if let Some(bid) = app_ref.bundle_id.as_deref().filter(|s| !s.is_empty()) {
        cmd.arg("-b").arg(bid);
    } else if let Some(name) = app_ref.name.as_deref().filter(|s| !s.is_empty()) {
        cmd.arg("-a").arg(name);
    } else {
        return false;
    }
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

fn collect_windows_for_pid(filter_pid: Option<u32>) -> Vec<WindowInfo> {
    let mut result = Vec::new();
    let info_ptr = unsafe {
        CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID)
    };
    if info_ptr.is_null() {
        return result;
    }
    let arr: CFArray<CFDictionary<CFString, CFType>> =
        unsafe { CFArray::wrap_under_create_rule(info_ptr) };

    let key_pid = CFString::new("kCGWindowOwnerPID");
    let key_num = CFString::new("kCGWindowNumber");
    let key_name = CFString::new("kCGWindowName");
    let key_layer = CFString::new("kCGWindowLayer");
    let key_bounds = CFString::new("kCGWindowBounds");
    let key_onscreen = CFString::new("kCGWindowIsOnscreen");

    for dict in arr.iter() {
        let layer = dict
            .find(&key_layer)
            .and_then(|v| v.downcast::<CFNumber>())
            .and_then(|n| n.to_i32())
            .unwrap_or(-1);
        if layer != 0 {
            continue;
        }
        let pid = dict
            .find(&key_pid)
            .and_then(|v| v.downcast::<CFNumber>())
            .and_then(|n| n.to_i32())
            .unwrap_or(0) as u32;
        if let Some(want) = filter_pid {
            if pid != want {
                continue;
            }
        }
        let wid = dict
            .find(&key_num)
            .and_then(|v| v.downcast::<CFNumber>())
            .and_then(|n| n.to_i64())
            .unwrap_or(0) as u64;
        let title = dict
            .find(&key_name)
            .and_then(|v| v.downcast::<CFString>())
            .map(|s| s.to_string());
        let onscreen = dict
            .find(&key_onscreen)
            .and_then(|v| v.downcast::<CFBoolean>())
            .map(bool::from)
            .unwrap_or(true);
        let bounds = dict
            .find(&key_bounds)
            .and_then(|v| v.downcast::<CFDictionary>())
            .map(|bdict| parse_cg_bounds(&bdict))
            .unwrap_or([0, 0, 0, 0]);
        if bounds[2] <= 1 || bounds[3] <= 1 {
            continue;
        }
        let idx = result.len();
        result.push(WindowInfo {
            index: idx,
            window_id: wid,
            pid,
            title,
            subrole: Some("AXStandardWindow".to_string()),
            text_preview: None,
            bounds,
            main: idx == 0,
            focused: idx == 0,
            onscreen,
            window_id_fallback: false,
        });
    }
    result
}

fn parse_cg_bounds(dict: &CFDictionary) -> [i32; 4] {
    let get_num = |k: &str| -> i32 {
        let cf_k = CFString::new(k);
        unsafe {
            dict.find(cf_k.as_concrete_TypeRef() as *const c_void)
                .map(|v| CFType::wrap_under_get_rule(*v))
                .and_then(|t| t.downcast::<CFNumber>())
                .and_then(|n| n.to_f64())
                .map(|f| f.round() as i32)
                .unwrap_or(0)
        }
    };
    [get_num("X"), get_num("Y"), get_num("Width"), get_num("Height")]
}

fn resolve_target_window(
    app_ax: &OwnedAxElement,
    pid: u32,
    requested_wid: Option<u64>,
) -> Result<(Option<OwnedAxElement>, WindowInfo), DaemonError> {
    let ax_windows = copy_ax_children(app_ax.as_ptr(), "AXWindows");
    let focused_ax = copy_ax_element(app_ax.as_ptr(), "AXFocusedWindow");
    let main_ax = copy_ax_element(app_ax.as_ptr(), "AXMainWindow");

    let mut chosen_ax: Option<OwnedAxElement> = None;
    let mut fallback = false;

    if let Some(want_wid) = requested_wid {
        for w in ax_windows {
            if ax_window_id(w.as_ptr()) == Some(want_wid) {
                chosen_ax = Some(w);
                break;
            }
        }
        if chosen_ax.is_none() {
            fallback = true;
            chosen_ax = focused_ax.or(main_ax);
        }
    } else {
        chosen_ax = focused_ax.or(main_ax).or_else(|| ax_windows.into_iter().next());
    }

    if let Some(ref w) = chosen_ax {
        let wid = ax_window_id(w.as_ptr()).unwrap_or(0);
        let title = read_ax_string(w.as_ptr(), "AXTitle");
        let subrole = read_ax_string(w.as_ptr(), "AXSubrole");
        let b = read_element_bounds(w.as_ptr()).unwrap_or(Bounds {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
        });
        let info = WindowInfo {
            index: 0,
            window_id: wid,
            pid,
            title,
            subrole,
            text_preview: None,
            bounds: [b.x, b.y, b.width, b.height],
            main: true,
            focused: true,
            onscreen: b.width > 0 && b.height > 0,
            window_id_fallback: fallback,
        };
        return Ok((chosen_ax, info));
    }

    // 兜底：从 CGWindowList 找该 pid 的首个窗口
    if let Some(mut cg_win) = collect_windows_for_pid(Some(pid)).into_iter().next() {
        cg_win.window_id_fallback = requested_wid.is_some() && requested_wid != Some(cg_win.window_id);
        return Ok((None, cg_win));
    }

    Err(DaemonError::new(
        "element_unavailable",
        "Target application has no accessible or visible window.",
    ))
}

fn ax_window_id(el: AXUIElementRef) -> Option<u64> {
    let mut wid: u32 = 0;
    let err = unsafe { _AXUIElementGetWindow(el, &mut wid) };
    if err == kAXErrorSuccess && wid > 0 {
        Some(wid as u64)
    } else {
        None
    }
}

fn copy_ax_element(parent: AXUIElementRef, attr_name: &str) -> Option<OwnedAxElement> {
    let attr = CFString::new(attr_name);
    let mut raw: CFTypeRef = std::ptr::null();
    let err = unsafe {
        AXUIElementCopyAttributeValue(parent, attr.as_concrete_TypeRef() as CFTypeRef, &mut raw)
    };
    if err == kAXErrorSuccess && !raw.is_null() {
        unsafe { OwnedAxElement::from_create(raw as AXUIElementRef) }
    } else {
        None
    }
}

fn copy_ax_children(parent: AXUIElementRef, attr_name: &str) -> Vec<OwnedAxElement> {
    let attr = CFString::new(attr_name);
    let mut raw: CFTypeRef = std::ptr::null();
    let err = unsafe {
        AXUIElementCopyAttributeValue(parent, attr.as_concrete_TypeRef() as CFTypeRef, &mut raw)
    };
    if err != kAXErrorSuccess || raw.is_null() {
        return Vec::new();
    }
    let arr: CFArray<CFType> = unsafe { CFArray::wrap_under_create_rule(raw as _) };
    let mut out = Vec::with_capacity(arr.len() as usize);
    for item in arr.iter() {
        if let Some(owned) = unsafe { OwnedAxElement::from_borrowed(item.as_CFTypeRef() as AXUIElementRef) } {
            out.push(owned);
        }
    }
    out
}

fn read_ax_string(el: AXUIElementRef, attr_name: &str) -> Option<String> {
    let attr = CFString::new(attr_name);
    let mut raw: CFTypeRef = std::ptr::null();
    let err = unsafe {
        AXUIElementCopyAttributeValue(el, attr.as_concrete_TypeRef() as CFTypeRef, &mut raw)
    };
    if err != kAXErrorSuccess || raw.is_null() {
        return None;
    }
    let cf = unsafe { CFType::wrap_under_create_rule(raw) };
    if let Some(s) = cf.downcast::<CFString>() {
        let text = s.to_string();
        if !text.trim().is_empty() {
            return Some(text);
        }
    } else if let Some(n) = cf.downcast::<CFNumber>() {
        if let Some(i) = n.to_i64() {
            return Some(i.to_string());
        }
    }
    None
}

fn read_ax_bool(el: AXUIElementRef, attr_name: &str) -> Option<bool> {
    let attr = CFString::new(attr_name);
    let mut raw: CFTypeRef = std::ptr::null();
    let err = unsafe {
        AXUIElementCopyAttributeValue(el, attr.as_concrete_TypeRef() as CFTypeRef, &mut raw)
    };
    if err != kAXErrorSuccess || raw.is_null() {
        return None;
    }
    let cf = unsafe { CFType::wrap_under_create_rule(raw) };
    cf.downcast::<CFBoolean>().map(bool::from)
}

fn is_ax_attr_settable(el: AXUIElementRef, attr_name: &str) -> bool {
    let attr = CFString::new(attr_name);
    let mut settable = false;
    let err = unsafe {
        AXUIElementIsAttributeSettable(el, attr.as_concrete_TypeRef() as CFTypeRef, &mut settable)
    };
    err == kAXErrorSuccess && settable
}

fn read_ax_actions(el: AXUIElementRef) -> Vec<String> {
    let mut raw: CFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyActionNames(el, &mut raw) };
    if err != kAXErrorSuccess || raw.is_null() {
        return Vec::new();
    }
    let arr: CFArray<CFString> = unsafe { CFArray::wrap_under_create_rule(raw as _) };
    arr.iter()
        .map(|s| {
            let raw_name = s.to_string();
            raw_name.strip_prefix("AX").unwrap_or(&raw_name).to_string()
        })
        .collect()
}

fn enable_app_accessibility(app_ax: AXUIElementRef) {
    let yes = CFBoolean::true_value();
    for attr_name in ["AXManualAccessibility", "AXEnhancedUserInterface"] {
        let attr = CFString::new(attr_name);
        unsafe {
            let _ = AXUIElementSetAttributeValue(
                app_ax,
                attr.as_concrete_TypeRef() as CFTypeRef,
                yes.as_concrete_TypeRef() as CFTypeRef,
            );
        }
    }
}

fn read_element_bounds(el: AXUIElementRef) -> Option<Bounds> {
    // 优先读取 AXFrame（Chromium/Electron/SwiftUI 常只暴露 AXFrame）
    let frame_attr = CFString::new("AXFrame");
    let mut frame_raw: CFTypeRef = std::ptr::null();
    let ef = unsafe {
        AXUIElementCopyAttributeValue(el, frame_attr.as_concrete_TypeRef() as CFTypeRef, &mut frame_raw)
    };
    if ef == kAXErrorSuccess && !frame_raw.is_null() {
        let mut rect = CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(0.0, 0.0));
        let ok = unsafe {
            AXValueGetValue(
                frame_raw as AXValueRef,
                kAXValueTypeCGRect,
                (&mut rect as *mut CGRect) as *mut c_void,
            )
        };
        unsafe { CFRelease(frame_raw) };
        if ok && rect.size.width > 0.0 && rect.size.height > 0.0 {
            return Some(Bounds {
                x: rect.origin.x.round() as i32,
                y: rect.origin.y.round() as i32,
                width: rect.size.width.round() as i32,
                height: rect.size.height.round() as i32,
            });
        }
    }

    let pos_attr = CFString::new("AXPosition");
    let size_attr = CFString::new("AXSize");
    let mut pos_raw: CFTypeRef = std::ptr::null();
    let mut size_raw: CFTypeRef = std::ptr::null();
    let e1 = unsafe {
        AXUIElementCopyAttributeValue(el, pos_attr.as_concrete_TypeRef() as CFTypeRef, &mut pos_raw)
    };
    let e2 = unsafe {
        AXUIElementCopyAttributeValue(el, size_attr.as_concrete_TypeRef() as CFTypeRef, &mut size_raw)
    };
    if e1 != kAXErrorSuccess || e2 != kAXErrorSuccess || pos_raw.is_null() || size_raw.is_null() {
        if !pos_raw.is_null() {
            unsafe { CFRelease(pos_raw) };
        }
        if !size_raw.is_null() {
            unsafe { CFRelease(size_raw) };
        }
        return None;
    }
    let mut pt = CGPoint::new(0.0, 0.0);
    let mut sz = CGSize::new(0.0, 0.0);
    let ok1 = unsafe { AXValueGetValue(pos_raw as AXValueRef, kAXValueTypeCGPoint, (&mut pt as *mut CGPoint) as *mut c_void) };
    let ok2 = unsafe { AXValueGetValue(size_raw as AXValueRef, kAXValueTypeCGSize, (&mut sz as *mut CGSize) as *mut c_void) };
    unsafe {
        CFRelease(pos_raw);
        CFRelease(size_raw);
    }
    if ok1 && ok2 {
        Some(Bounds {
            x: pt.x.round() as i32,
            y: pt.y.round() as i32,
            width: sz.width.round() as i32,
            height: sz.height.round() as i32,
        })
    } else {
        None
    }
}

fn normalize_macos_role(role: &str) -> String {
    role.strip_prefix("AX")
        .unwrap_or(role)
        .to_ascii_lowercase()
}

/// 递归遍历 AX 子树并进行语义剪枝（自动跳过无意义布局容器，大幅压缩 Token 同时保留所有可操作与文本节点）。
fn collect_ax_subtree(
    node: &OwnedAxElement,
    depth: usize,
    max_elements: usize,
    out: &mut Vec<FrozenElement>,
) {
    if out.len() >= max_elements || depth > 18 {
        return;
    }

    let role_raw = read_ax_string(node.as_ptr(), "AXRole").unwrap_or_else(|| "Unknown".into());
    let kind = normalize_macos_role(&role_raw);
    let title = read_ax_string(node.as_ptr(), "AXTitle");
    let value = read_ax_string(node.as_ptr(), "AXValue");
    let description = read_ax_string(node.as_ptr(), "AXDescription")
        .or_else(|| read_ax_string(node.as_ptr(), "AXHelp"));
    let bounds = read_element_bounds(node.as_ptr()).unwrap_or(Bounds {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
    });
    let actions = read_ax_actions(node.as_ptr());
    let enabled = read_ax_bool(node.as_ptr(), "AXEnabled").unwrap_or(true);
    let focused = read_ax_bool(node.as_ptr(), "AXFocused").unwrap_or(false);
    let settable = is_ax_attr_settable(node.as_ptr(), "AXValue");
    let selectable = is_ax_attr_settable(node.as_ptr(), "AXSelectedTextRange");

    let has_content = title.is_some() || value.is_some() || description.is_some();
    let has_bounds = bounds.width > 0 && bounds.height > 0;
    let has_meaningful_action = actions.iter().any(|a| {
        !matches!(
            a.to_ascii_lowercase().as_str(),
            "showmenu" | "scrolltovisible" | "scrollto"
        )
    });
    let is_structural_noise = matches!(
        kind.as_str(),
        "group" | "splitgroup" | "layoutarea" | "generic" | "webarea" | "scrollarea"
    ) && !has_content
        && !has_meaningful_action
        && !settable;

    let emitted = depth > 0
        && (has_bounds || has_content)
        && !is_structural_noise
        && (is_interactive_kind(&kind) || has_content || has_meaningful_action || settable);

    if emitted {
        if let Some(retained) = unsafe { OwnedAxElement::from_borrowed(node.as_ptr()) } {
            let idx = out.len();
            out.push(FrozenElement {
                handle: retained,
                meta: AxElement {
                    index: idx,
                    kind,
                    title,
                    value,
                    description,
                    actions,
                    bounds,
                    depth,
                    focused,
                    enabled,
                    settable,
                    selectable,
                },
            });
        }
    }

    // 根节点 (depth == 0) 本身不输出，但其直接子节点深度必须从 1 开始；中间被剪枝的容器才保持当前缩进深度
    let next_depth = if depth == 0 || emitted { depth + 1 } else { depth };
    let children = copy_ax_children(node.as_ptr(), "AXVisibleChildren");
    let children = if children.is_empty() {
        copy_ax_children(node.as_ptr(), "AXChildren")
    } else {
        children
    };
    for child in children {
        if out.len() >= max_elements {
            break;
        }
        collect_ax_subtree(&child, next_depth, max_elements, out);
    }
}

fn capture_window_screenshot(
    window: &WindowInfo,
    max_edge: u32,
) -> Result<ScreenshotPayload, String> {
    if !unsafe { CGPreflightScreenCaptureAccess() } {
        return Err("screen_recording_permission_denied".to_string());
    }
    let [wx, wy, ww, wh] = window.bounds;
    let cg_image: Option<CGImage> = if window.window_id > 0 {
        let ptr = unsafe {
            CGWindowListCreateImage(
                CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(0.0, 0.0)),
                kCGWindowListOptionIncludingWindow,
                window.window_id as u32,
                kCGWindowImageBoundsIgnoreFraming,
            )
        };
        if ptr.is_null() {
            None
        } else {
            Some(unsafe { CGImage::from_ptr(ptr) })
        }
    } else {
        None
    };

    let (img, origin_x, origin_y, logical_w, logical_h) = match cg_image {
        Some(image) => (
            image,
            wx as f64,
            wy as f64,
            if ww > 0 { ww as f64 } else { 0.0 },
            if wh > 0 { wh as f64 } else { 0.0 },
        ),
        None => {
            let display = CGDisplay::main();
            let bounds = display.bounds();
            let full = display
                .image()
                .ok_or_else(|| "window_not_rendered_or_hidden".to_string())?;
            (
                full,
                bounds.origin.x,
                bounds.origin.y,
                bounds.size.width,
                bounds.size.height,
            )
        }
    };

    let raw_ptr = img.as_ptr() as *mut c_void;
    let width = unsafe { CGImageGetWidth(raw_ptr) };
    let height = unsafe { CGImageGetHeight(raw_ptr) };
    let bpr = unsafe { CGImageGetBytesPerRow(raw_ptr) };
    let bpp = unsafe { CGImageGetBitsPerPixel(raw_ptr) };
    if width == 0 || height == 0 || bpp < 32 {
        return Err("screenshot_blank".to_string());
    }

    let provider = unsafe { CGImageGetDataProvider(raw_ptr) };
    if provider.is_null() {
        return Err("screenshot_provider_unavailable".to_string());
    }
    let cf_data = unsafe { CGDataProviderCopyData(provider) };
    if cf_data.is_null() {
        return Err("screenshot_data_unavailable".to_string());
    }
    let data_ptr = unsafe { CFDataGetBytePtr(cf_data) };
    let data_len = unsafe { CFDataGetLength(cf_data) as usize };
    let src = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };

    // CGImage 默认是 BGRA（little-endian premultiplied），转 RGBA 供标准 PNG 编码
    let mut rgba = vec![0u8; width * height * 4];
    for y in 0..height {
        let row_src = y * bpr;
        let row_dst = y * width * 4;
        if row_src + width * 4 > src.len() {
            break;
        }
        for x in 0..width {
            let s = row_src + x * 4;
            let d = row_dst + x * 4;
            rgba[d] = src[s + 2];     // R
            rgba[d + 1] = src[s + 1]; // G
            rgba[d + 2] = src[s];     // B
            rgba[d + 3] = src[s + 3]; // A
        }
    }
    unsafe { CFRelease(cf_data) };

    encode_rgba_screenshot(
        rgba,
        width as u32,
        height as u32,
        origin_x,
        origin_y,
        logical_w,
        logical_h,
        max_edge,
    )
    .map_err(|e| e.message)
}

fn perform_ax_action(el: AXUIElementRef, action: &str) -> Result<(), AXError> {
    let cf_action = CFString::new(action);
    let err = unsafe { AXUIElementPerformAction(el, cf_action.as_concrete_TypeRef() as CFTypeRef) };
    if err == kAXErrorSuccess {
        Ok(())
    } else {
        Err(err)
    }
}

fn normalize_macos_action_name(action: &str) -> String {
    let trimmed = action.trim();
    if trimmed.starts_with("AX") {
        return trimmed.to_string();
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "press" | "click" => "AXPress".into(),
        "show menu" | "showmenu" | "contextmenu" => "AXShowMenu".into(),
        "confirm" => "AXConfirm".into(),
        "cancel" => "AXCancel".into(),
        "raise" | "focus" => "AXRaise".into(),
        "increment" => "AXIncrement".into(),
        "decrement" => "AXDecrement".into(),
        "pick" | "select" => "AXPick".into(),
        other => format!("AX{}", other.replace(' ', "")),
    }
}

fn modifiers_to_cg_flags(modifiers: &str) -> CGEventFlags {
    let mut flags = CGEventFlags::CGEventFlagNull;
    for part in modifiers.split('+').map(|s| s.trim().to_ascii_lowercase()) {
        match part.as_str() {
            "cmd" | "command" | "super" | "meta" => flags |= CGEventFlags::CGEventFlagCommand,
            "ctrl" | "control" => flags |= CGEventFlags::CGEventFlagControl,
            "alt" | "option" => flags |= CGEventFlags::CGEventFlagAlternate,
            "shift" => flags |= CGEventFlags::CGEventFlagShift,
            _ => {}
        }
    }
    flags
}

fn post_mouse_click(
    x: f64,
    y: f64,
    button: MouseButton,
    click_count: u32,
    flags: CGEventFlags,
) -> Result<(), DaemonError> {
    let src = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| DaemonError::new("internal", "Failed to create CGEventSource"))?;
    let pt = CGPoint::new(x, y);
    let (down_type, up_type, cg_btn) = match button {
        MouseButton::Left => (
            CGEventType::LeftMouseDown,
            CGEventType::LeftMouseUp,
            CGMouseButton::Left,
        ),
        MouseButton::Right => (
            CGEventType::RightMouseDown,
            CGEventType::RightMouseUp,
            CGMouseButton::Right,
        ),
        MouseButton::Middle => (
            CGEventType::OtherMouseDown,
            CGEventType::OtherMouseUp,
            CGMouseButton::Center,
        ),
    };
    for i in 1..=click_count {
        let down = CGEvent::new_mouse_event(src.clone(), down_type, pt, cg_btn)
            .map_err(|_| DaemonError::new("internal", "Failed to create mouse down CGEvent"))?;
        down.set_flags(flags);
        down.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, i as i64);
        down.post(CGEventTapLocation::HID);

        let up = CGEvent::new_mouse_event(src.clone(), up_type, pt, cg_btn)
            .map_err(|_| DaemonError::new("internal", "Failed to create mouse up CGEvent"))?;
        up.set_flags(flags);
        up.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, i as i64);
        up.post(CGEventTapLocation::HID);

        if i < click_count {
            thread::sleep(Duration::from_millis(25));
        }
    }
    Ok(())
}

fn post_mouse_drag(from: (f64, f64), to: (f64, f64), flags: CGEventFlags) -> Result<(), DaemonError> {
    let src = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| DaemonError::new("internal", "Failed to create CGEventSource"))?;
    let p0 = CGPoint::new(from.0, from.1);
    let p1 = CGPoint::new(to.0, to.1);

    let down = CGEvent::new_mouse_event(src.clone(), CGEventType::LeftMouseDown, p0, CGMouseButton::Left)
        .map_err(|_| DaemonError::new("internal", "Failed to create drag down event"))?;
    down.set_flags(flags);
    down.post(CGEventTapLocation::HID);
    thread::sleep(Duration::from_millis(35));

    const STEPS: usize = 12;
    for step in 1..=STEPS {
        let t = step as f64 / STEPS as f64;
        let pt = CGPoint::new(from.0 + (to.0 - from.0) * t, from.1 + (to.1 - from.1) * t);
        let drag = CGEvent::new_mouse_event(src.clone(), CGEventType::LeftMouseDragged, pt, CGMouseButton::Left)
            .map_err(|_| DaemonError::new("internal", "Failed to create drag move event"))?;
        drag.set_flags(flags);
        drag.post(CGEventTapLocation::HID);
        thread::sleep(Duration::from_millis(12));
    }

    let up = CGEvent::new_mouse_event(src, CGEventType::LeftMouseUp, p1, CGMouseButton::Left)
        .map_err(|_| DaemonError::new("internal", "Failed to create drag up event"))?;
    up.set_flags(flags);
    up.post(CGEventTapLocation::HID);
    Ok(())
}

fn post_scroll(x: f64, y: f64, dy: i32, dx: i32) -> Result<(), DaemonError> {
    let src = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| DaemonError::new("internal", "Failed to create CGEventSource"))?;
    let mv = CGEvent::new_mouse_event(
        src.clone(),
        CGEventType::MouseMoved,
        CGPoint::new(x, y),
        CGMouseButton::Left,
    )
    .map_err(|_| DaemonError::new("internal", "Failed to create move event"))?;
    mv.post(CGEventTapLocation::HID);

    let scroll_ptr = unsafe { CGEventCreateScrollWheelEvent(std::ptr::null_mut(), 1, 2, dy, dx) };
    if scroll_ptr.is_null() {
        return Err(DaemonError::new("internal", "Failed to create scroll event"));
    }
    unsafe {
        // kCGHIDEventTap = 0
        CGEventPost(0, scroll_ptr);
        CFRelease(scroll_ptr as CFTypeRef);
    }
    Ok(())
}

fn post_unicode_text(text: &str) -> Result<(), DaemonError> {
    let src = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| DaemonError::new("internal", "Failed to create CGEventSource"))?;
    let utf16: Vec<u16> = text.encode_utf16().collect();
    // CGEventKeyboardSetUnicodeString 单次最多安全发送 20 个 UTF-16 code units
    for chunk in utf16.chunks(16) {
        let down = CGEvent::new_keyboard_event(src.clone(), 0, true)
            .map_err(|_| DaemonError::new("internal", "Failed to create key down event"))?;
        let up = CGEvent::new_keyboard_event(src.clone(), 0, false)
            .map_err(|_| DaemonError::new("internal", "Failed to create key up event"))?;
        unsafe {
            CGEventKeyboardSetUnicodeString(
                down.as_ptr() as *mut c_void,
                chunk.len(),
                chunk.as_ptr(),
            );
            CGEventKeyboardSetUnicodeString(
                up.as_ptr() as *mut c_void,
                chunk.len(),
                chunk.as_ptr(),
            );
        }
        down.post(CGEventTapLocation::HID);
        up.post(CGEventTapLocation::HID);
        thread::sleep(Duration::from_millis(6));
    }
    Ok(())
}

fn post_key_chord(chord: &str, repeat: u32, hold_seconds: Option<f64>) -> Result<(), DaemonError> {
    // hold_seconds 统一校验 (0, 10]，非法值拒绝而不是静默截断（spec §4.9）；
    // 在任何按键解析 / 事件创建之前校验，保证非法参数不会产生任何输入副作用。
    let hold = crate::platform::linux_support::normalize_hold_seconds(hold_seconds)
        .map_err(|msg| DaemonError::new("invalid_request", msg))?;
    let (mods, main) = parse_key_chord(chord);
    let mut flags = CGEventFlags::CGEventFlagNull;
    for m in &mods {
        match m.as_str() {
            "cmd" => flags |= CGEventFlags::CGEventFlagCommand,
            "ctrl" => flags |= CGEventFlags::CGEventFlagControl,
            "alt" => flags |= CGEventFlags::CGEventFlagAlternate,
            "shift" => flags |= CGEventFlags::CGEventFlagShift,
            _ => {}
        }
    }
    let keycode = macos_keycode(&main).ok_or_else(|| {
        DaemonError::new("invalid_request", format!("Unsupported macOS key token: '{main}'"))
    })?;
    let src = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| DaemonError::new("internal", "Failed to create CGEventSource"))?;

    for i in 0..repeat {
        let down = CGEvent::new_keyboard_event(src.clone(), keycode, true)
            .map_err(|_| DaemonError::new("internal", "Failed to create key down event"))?;
        down.set_flags(flags);
        down.post(CGEventTapLocation::HID);

        if let Some(d) = hold {
            thread::sleep(d);
        }

        let up = CGEvent::new_keyboard_event(src.clone(), keycode, false)
            .map_err(|_| DaemonError::new("internal", "Failed to create key up event"))?;
        up.set_flags(flags);
        up.post(CGEventTapLocation::HID);

        if i + 1 < repeat {
            thread::sleep(Duration::from_millis(20));
        }
    }
    Ok(())
}

fn macos_keycode(key: &str) -> Option<u16> {
    Some(match key {
        "a" => 0, "s" => 1, "d" => 2, "f" => 3, "h" => 4, "g" => 5, "z" => 6, "x" => 7,
        "c" => 8, "v" => 9, "b" => 11, "q" => 12, "w" => 13, "e" => 14, "r" => 15, "y" => 16,
        "t" => 17, "1" => 18, "2" => 19, "3" => 20, "4" => 21, "6" => 22, "5" => 23, "=" => 24,
        "9" => 25, "7" => 26, "-" => 27, "8" => 28, "0" => 29, "]" => 30, "o" => 31, "u" => 32,
        "[" => 33, "i" => 34, "p" => 35, "return" | "enter" => 36, "l" => 37, "j" => 38,
        "'" => 39, "k" => 40, ";" => 41, "\\" => 42, "," => 43, "/" => 44, "n" => 45, "m" => 46,
        "." => 47, "tab" => 48, "space" => 49, "`" => 50, "backspace" | "delete" => 51,
        "esc" | "escape" => 53,
        "f1" => 122, "f2" => 120, "f3" => 99, "f4" => 118, "f5" => 96, "f6" => 97,
        "f7" => 98, "f8" => 100, "f9" => 101, "f10" => 109, "f11" => 103, "f12" => 111,
        "home" => 115, "pageup" => 116, "forward_delete" => 117, "end" => 119, "pagedown" => 121,
        "left" => 123, "right" => 124, "down" => 125, "up" => 126,
        _ => return None,
    })
}
