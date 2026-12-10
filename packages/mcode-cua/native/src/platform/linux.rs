use crate::image_util::{encode_png_bytes, encode_rgba_screenshot};
use crate::platform::linux_support::{
    decode_atspi_states, file_uri_to_path, find_executable_in_path, normalize_hold_seconds, AtspiStates,
};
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
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::thread;
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// AT-SPI / 会话总线单次 D-Bus 方法调用超时（spec §4.12）。
const DBUS_METHOD_TIMEOUT: Duration = Duration::from_secs(1);
/// 单次 capture_app 的 AT-SPI 遍历总 deadline；超时返回部分树并标记 truncated。
const CAPTURE_TRAVERSAL_DEADLINE: Duration = Duration::from_secs(6);
/// list_apps / list_windows 遍历的总 deadline。
const LIST_TRAVERSAL_DEADLINE: Duration = Duration::from_secs(4);
/// 单节点子元素上限；超出部分不遍历并标记 truncated。
const MAX_CHILDREN_PER_NODE: i32 = 200;
/// Wayland portal 截图等待 Response 信号的上限。
const PORTAL_RESPONSE_TIMEOUT: Duration = Duration::from_secs(5);
use x11rb::connection::Connection as X11Connection;
use x11rb::protocol::xproto::{ConnectionExt as XprotoExt, ImageFormat};
use x11rb::protocol::xtest::ConnectionExt as XtestExt;
use x11rb::rust_connection::RustConnection;
use zbus::blocking::{Connection as DbusConnection, Proxy};
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value as ZValue};

#[derive(Clone, Debug)]
struct AtspiAddress {
    bus_name: String,
    object_path: String,
}

struct FrozenElement {
    address: AtspiAddress,
    meta: AxElement,
}

#[allow(dead_code)]
struct FrozenSnapshot {
    session_id: String,
    app: AppInfo,
    window: WindowInfo,
    elements: Vec<FrozenElement>,
}

pub struct LinuxPlatform {
    atspi_conn: Option<DbusConnection>,
    session_bus: Option<DbusConnection>,
    x11: Option<(RustConnection, usize)>,
    snapshots: SnapshotStore<FrozenSnapshot>,
    seq: u64,
}

/// 一次 AT-SPI 遍历的预算：总 deadline + 是否发生截断（及原因）。
struct Traversal {
    deadline: Instant,
    truncated: Option<&'static str>,
}

impl Traversal {
    fn new(budget: Duration) -> Self {
        Self {
            deadline: Instant::now() + budget,
            truncated: None,
        }
    }

    /// deadline 已过时记录截断原因并返回 true。
    fn expired(&mut self) -> bool {
        if Instant::now() >= self.deadline {
            self.truncated
                .get_or_insert("accessibility traversal deadline exceeded");
            true
        } else {
            false
        }
    }

    fn mark(&mut self, reason: &'static str) {
        self.truncated.get_or_insert(reason);
    }
}

impl LinuxPlatform {
    pub fn new() -> Self {
        let session_bus = connect_session_bus();
        let atspi_conn = connect_atspi(session_bus.as_ref());
        let x11 = x11rb::connect(None).ok();
        Self {
            atspi_conn,
            session_bus,
            x11,
            snapshots: SnapshotStore::new(),
            seq: 0,
        }
    }

    fn ensure_atspi(&mut self) -> Option<&DbusConnection> {
        if self.atspi_conn.is_none() {
            if self.session_bus.is_none() {
                self.session_bus = connect_session_bus();
            }
            self.atspi_conn = connect_atspi(self.session_bus.as_ref());
        }
        self.atspi_conn.as_ref()
    }

    fn next_state_id(&mut self) -> String {
        self.seq += 1;
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        format!("linux-state-{}-{ts:x}", self.seq)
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
                if let Some(conn) = &self.atspi_conn {
                    if let Some(live) = atspi_get_extents(conn, &el.address) {
                        if live.width > 0 && live.height > 0 {
                            return Ok((
                                live.x as f64 + live.width as f64 / 2.0,
                                live.y as f64 + live.height as f64 / 2.0,
                            ));
                        }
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

    /// 全局按键回退前确认目标 App 在前台（spec §4.11）。
    /// 修复原因（v4.2.1）：set_value 在 EditableText 不可用时回退为「点击 + ctrl+a + ctrl+v」，
    /// 旧实现不校验前台：目标窗口在后台时，全选 + 粘贴会落到用户当前前台窗口并覆盖其内容。
    /// 目标 pid 优先取冻结快照所属 App，其次 app_ref；无法确认前台（无 AT-SPI 激活信息）时 fail-closed。
    fn assert_target_frontmost_for_keyboard_fallback(
        &mut self,
        session_id: &str,
        state_id: Option<&str>,
        app_ref: Option<&AppRef>,
        action: &str,
    ) -> Result<(), DaemonError> {
        let snapshot_pid = self
            .snapshots
            .resolve(session_id, state_id)
            .ok()
            .map(|(_, snap)| snap.app.pid);
        let apps = self.list_apps()?;
        let pid = snapshot_pid.or_else(|| app_ref.and_then(|r| find_matching_app(&apps, Some(r)).map(|a| a.pid)));
        match pid {
            Some(p) if is_app_frontmost(&apps, p) => Ok(()),
            _ => Err(DaemonError::new(
                "foreground_required",
                format!(
                    "{action} keyboard fallback refused: the target app is not confirmed frontmost, so ctrl+a / ctrl+v would edit the user's foreground window. Bring the app to front, or use an element that implements AT-SPI2 EditableText (strategy='a11y')."
                ),
            )),
        }
    }

    fn assert_foreground_if_event(
        &mut self,
        strategy: ActionStrategy,
        app_ref: Option<&AppRef>,
    ) -> Result<(), DaemonError> {
        if strategy != ActionStrategy::Event {
            return Ok(());
        }
        let Some(r) = app_ref else {
            return Ok(());
        };
        let apps = self.list_apps()?;
        let active = apps.iter().find(|a| a.active);
        let Some(target) = find_matching_app(&apps, Some(r)) else {
            return Err(DaemonError::new(
                "foreground_required",
                "Target application is not running; strategy='event' requires it to be frontmost.",
            ));
        };
        if let Some(act) = active {
            if act.pid != target.pid {
                return Err(DaemonError::new(
                    "foreground_required",
                    format!(
                        "Target application {} (pid {}) is not frontmost; strategy='event' refused to send global input.",
                        target.name.as_deref().unwrap_or("unknown"),
                        target.pid
                    ),
                ));
            }
        }
        Ok(())
    }

    fn capture_screenshot_linux(
        &self,
        window: &WindowInfo,
        max_edge: u32,
    ) -> Result<ScreenshotPayload, String> {
        let is_wayland = env::var_os("WAYLAND_DISPLAY").is_some();

        // 1. Wayland 首选原生 xdg-desktop-portal Screenshot（适配 Ubuntu 24/26 GNOME & KDE）
        if is_wayland {
            if let Some(bus) = &self.session_bus {
                if let Ok(png) = portal_screenshot(bus) {
                    return encode_cropped_or_full_png(&png, window, max_edge);
                }
            }
            if let Ok(png) = run_screenshot_tool("grim", &[]) {
                return encode_cropped_or_full_png(&png, window, max_edge);
            }
        }

        // 2. X11 优先零子进程原生 x11rb GetImage
        if let Some((ref conn, screen_num)) = self.x11 {
            if let Ok(payload) = x11_capture_screenshot(conn, screen_num, window, max_edge) {
                return Ok(payload);
            }
        }

        // 3. 命令行兜底（gnome-screenshot / spectacle / scrot / imagemagick）
        for (bin, args) in [
            ("gnome-screenshot", vec!["-f"]),
            ("spectacle", vec!["-b", "-n", "-f", "-o"]),
            ("scrot", vec![]),
            ("import", vec!["-window", "root"]),
        ] {
            if let Ok(png) = run_screenshot_tool(bin, &args) {
                return encode_cropped_or_full_png(&png, window, max_edge);
            }
        }

        Err("No Linux screenshot backend succeeded (tried xdg-desktop-portal, x11rb, grim, gnome-screenshot, spectacle, scrot).".to_string())
    }

    fn send_pointer_click(
        &self,
        x: f64,
        y: f64,
        button: MouseButton,
        click_count: u32,
    ) -> Result<(), DaemonError> {
        let xi = x.round() as i32;
        let yi = y.round() as i32;

        // 优先纯 Rust X11 XTest（零子进程 < 2ms）
        if let Some((ref conn, screen_num)) = self.x11 {
            if x11_click(conn, screen_num, xi, yi, button, click_count).is_ok() {
                return Ok(());
            }
        }

        // Wayland / 回退工具
        let btn_code = match button {
            MouseButton::Left => "1",
            MouseButton::Middle => "2",
            MouseButton::Right => "3",
        };
        let mut failures: Vec<String> = Vec::new();
        if command_exists("xdotool") {
            match run_input_tool(
                "xdotool",
                &[
                    "mousemove",
                    "--sync",
                    &xi.to_string(),
                    &yi.to_string(),
                    "click",
                    "--repeat",
                    &click_count.to_string(),
                    btn_code,
                ],
            ) {
                Ok(()) => return Ok(()),
                Err(reason) => failures.push(reason),
            }
        }
        if command_exists("ydotool") {
            let ybtn = match button {
                MouseButton::Left => "0xC0",
                MouseButton::Right => "0xC1",
                MouseButton::Middle => "0xC2",
            };
            // 修复原因：旧实现不检查 ydotool 退出码，ydotoold 未运行时也返回成功（假成功）。
            run_input_tool(
                "ydotool",
                &["mousemove", "--absolute", "-x", &xi.to_string(), "-y", &yi.to_string()],
            )
            .map_err(|reason| linux_input_error(&format!("pointer move failed: {reason}"), false))?;
            for i in 0..click_count {
                if let Err(reason) = run_input_tool("ydotool", &["click", ybtn]) {
                    return Err(linux_input_error(&format!("click failed: {reason}"), i > 0));
                }
            }
            return Ok(());
        }

        Err(linux_input_error(
            &if failures.is_empty() {
                "no pointer input backend available (XTest connection failed and xdotool/ydotool are not installed)".to_string()
            } else {
                failures.join("; ")
            },
            false,
        ))
    }

    fn send_pointer_drag(&self, from: (f64, f64), to: (f64, f64)) -> Result<(), DaemonError> {
        let (x0, y0) = (from.0.round() as i32, from.1.round() as i32);
        let (x1, y1) = (to.0.round() as i32, to.1.round() as i32);
        if let Some((ref conn, screen_num)) = self.x11 {
            if x11_drag(conn, screen_num, (x0, y0), (x1, y1)).is_ok() {
                return Ok(());
            }
        }
        if command_exists("xdotool") {
            return run_input_tool(
                "xdotool",
                &[
                    "mousemove", "--sync", &x0.to_string(), &y0.to_string(),
                    "mousedown", "1",
                    "mousemove", "--sync", &x1.to_string(), &y1.to_string(),
                    "mouseup", "1",
                ],
            )
            .map_err(|reason| linux_input_error(&format!("drag failed: {reason}"), false));
        }
        Err(linux_input_error(
            "no drag backend available (XTest connection failed and xdotool is not installed)",
            false,
        ))
    }

    fn send_pointer_scroll(
        &self,
        x: f64,
        y: f64,
        dir: ScrollDirection,
        pages: f64,
    ) -> Result<(), DaemonError> {
        let clicks = (pages.clamp(0.1, 100.0) * 5.0).round().max(1.0) as u32;
        let btn = match dir {
            ScrollDirection::Up => 4u8,
            ScrollDirection::Down => 5u8,
            ScrollDirection::Left => 6u8,
            ScrollDirection::Right => 7u8,
        };
        let (xi, yi) = (x.round() as i32, y.round() as i32);
        if let Some((ref conn, screen_num)) = self.x11 {
            if x11_scroll(conn, screen_num, xi, yi, btn, clicks).is_ok() {
                return Ok(());
            }
        }
        if command_exists("xdotool") {
            return run_input_tool(
                "xdotool",
                &[
                    "mousemove", "--sync", &xi.to_string(), &yi.to_string(),
                    "click", "--repeat", &clicks.to_string(), &btn.to_string(),
                ],
            )
            .map_err(|reason| linux_input_error(&format!("scroll failed: {reason}"), false));
        }
        Err(linux_input_error(
            "no scroll backend available (XTest connection failed and xdotool is not installed)",
            false,
        ))
    }

    fn send_key_chord(
        &self,
        chord: &str,
        repeat: u32,
        hold_seconds: Option<f64>,
    ) -> Result<(), DaemonError> {
        let hold = normalize_hold_seconds(hold_seconds)
            .map_err(|msg| DaemonError::new("invalid_request", msg))?;
        let (mods, main) = parse_key_chord(chord);
        let mapped_main = map_x11_key_name(&main);
        let mut tokens: Vec<String> = mods
            .iter()
            .map(|m| match m.as_str() {
                "ctrl" => "ctrl".to_string(),
                "cmd" | "super" => "super".to_string(),
                "alt" => "alt".to_string(),
                "shift" => "shift".to_string(),
                other => other.to_string(),
            })
            .collect();
        tokens.push(mapped_main.to_string());
        let xdo_chord = tokens.join("+");

        if command_exists("xdotool") {
            for i in 0..repeat.max(1) {
                // 修复原因：旧实现 xdotool 失败只 break 仍返回 Ok（假成功），且忽略 hold_seconds。
                let res = match hold {
                    Some(d) => run_input_tool("xdotool", &["keydown", "--clearmodifiers", &xdo_chord]).and_then(|()| {
                        thread::sleep(d);
                        run_input_tool("xdotool", &["keyup", "--clearmodifiers", &xdo_chord])
                    }),
                    None => run_input_tool("xdotool", &["key", "--clearmodifiers", &xdo_chord]),
                };
                if let Err(reason) = res {
                    return Err(linux_input_error(
                        &format!("key '{chord}' failed: {reason}"),
                        i > 0,
                    ));
                }
            }
            return Ok(());
        }
        if hold.is_some() {
            return Err(DaemonError::new(
                "invalid_request",
                "hold_seconds requires xdotool on Linux; install xdotool or omit hold_seconds.",
            ));
        }
        if command_exists("wtype") && mods.len() <= 2 {
            let mut cmd = Command::new("wtype");
            for m in &mods {
                cmd.arg("-M").arg(m);
            }
            cmd.arg("-k").arg(mapped_main);
            for m in mods.iter().rev() {
                cmd.arg("-m").arg(m);
            }
            let mut sent = 0u32;
            for _ in 0..repeat.max(1) {
                match command_status_detail(&mut cmd) {
                    Ok(()) => sent += 1,
                    Err(reason) => {
                        return Err(linux_input_error(
                            &format!("wtype key '{chord}' failed: {reason}"),
                            sent > 0,
                        ))
                    }
                }
            }
            return Ok(());
        }
        Err(linux_input_error(
            &format!("no key input backend for '{chord}' (install xdotool, or wtype for chords with at most 2 modifiers)"),
            false,
        ))
    }

    fn send_type_text(&self, text: &str) -> Result<(), DaemonError> {
        // wtype / xdotool 失败时不会已经输入一部分字符（单次调用要么启动失败、要么整体完成），
        // 因此可以安全回退到剪贴板粘贴；剪贴板粘贴本身的失败会如实向上返回（send_key_chord 已检查退出码）。
        if command_exists("wtype") && env::var_os("WAYLAND_DISPLAY").is_some() {
            if run_input_tool("wtype", &[text]).is_ok() {
                return Ok(());
            }
        }
        if command_exists("xdotool") && text.is_ascii() {
            if run_input_tool("xdotool", &["type", "--clearmodifiers", "--delay", "8", text]).is_ok() {
                return Ok(());
            }
        }
        // 非 ASCII（如中文）或无直接输入工具时自动走无痕剪贴板粘贴
        with_preserved_clipboard(text, || self.send_key_chord("ctrl+v", 1, None))
    }
}

impl NativePlatform for LinuxPlatform {
    fn health(&mut self) -> Result<HealthResult, DaemonError> {
        let is_wayland = env::var_os("WAYLAND_DISPLAY").is_some();
        let atspi_ok = self.ensure_atspi().is_some();
        let x11_ok = self.x11.is_some();
        let portal_ok = self.session_bus.is_some();

        let mut caps = vec!["clipboard_preserve".to_string()];
        if atspi_ok {
            caps.push("ax_tree".into());
            caps.push("frozen_handles".into());
            caps.push("background_actions".into());
        }
        if is_wayland && portal_ok {
            caps.push("wayland_portal".into());
        }
        if x11_ok {
            caps.push("x11_xtest".into());
            caps.push("window_capture".into());
        }

        Ok(HealthResult {
            version: DAEMON_VERSION.to_string(),
            platform: "linux".to_string(),
            backend: if is_wayland {
                "mcode-native-linux-atspi-wayland"
            } else {
                "mcode-native-linux-atspi-x11"
            }
            .to_string(),
            ready: atspi_ok || x11_ok || portal_ok,
            accessibility: if atspi_ok { "granted" } else { "unknown" }.to_string(),
            screen_recording: if portal_ok || x11_ok { "granted" } else { "unknown" }.to_string(),
            capabilities: caps,
            message: if atspi_ok {
                None
            } else {
                Some("AT-SPI2 accessibility bus was not detected; enable desktop accessibility (gsettings set org.gnome.desktop.interface toolkit-accessibility true) for full background control.".into())
            },
        })
    }

    fn request_access(&mut self) -> Result<HealthResult, DaemonError> {
        // 自动尝试在会话总线开启 GNOME/AT-SPI2 辅助功能标志，让用户免手动敲命令
        if let Some(ref bus) = self.session_bus {
            if let Ok(proxy) = Proxy::new(
                bus,
                "org.a11y.Bus",
                "/org/a11y/bus",
                "org.freedesktop.DBus.Properties",
            ) {
                let _: Result<(), _> = proxy.call(
                    "Set",
                    &("org.a11y.Status", "IsEnabled", ZValue::Bool(true)),
                );
            }
        }
        self.atspi_conn = None;
        let _ = self.ensure_atspi();
        self.health()
    }

    fn list_apps(&mut self) -> Result<Vec<AppInfo>, DaemonError> {
        let mut apps = Vec::new();
        if let Some(conn) = self.ensure_atspi() {
            apps = atspi_list_apps(conn, &mut Traversal::new(LIST_TRAVERSAL_DEADLINE));
        }
        if apps.is_empty() {
            apps = fallback_wmctrl_apps();
        }
        Ok(apps)
    }

    fn list_windows(&mut self, app_ref: Option<&AppRef>) -> Result<Vec<WindowInfo>, DaemonError> {
        let apps = self.list_apps()?;
        let target_pid = app_ref.and_then(|r| find_matching_app(&apps, Some(r)).map(|a| a.pid));
        if let Some(conn) = self.ensure_atspi() {
            let wins = atspi_list_windows(conn, target_pid, &mut Traversal::new(LIST_TRAVERSAL_DEADLINE));
            if !wins.is_empty() {
                return Ok(wins);
            }
        }
        Ok(fallback_wmctrl_windows(target_pid))
    }

    fn capture_app(&mut self, params: CaptureAppParams) -> Result<CaptureResult, DaemonError> {
        let apps = self.list_apps()?;
        let target_app = find_matching_app(&apps, params.app_ref.as_ref()).cloned().ok_or_else(|| {
            DaemonError::new(
                "invalid_request",
                "target app is not running, and no installed application matched the given app_ref.",
            )
        })?;

        let requested_wid = params.app_ref.as_ref().and_then(|r| r.window_id);
        let max_elements = params.max_elements.clamp(20, 1200);

        let mut traversal = Traversal::new(CAPTURE_TRAVERSAL_DEADLINE);
        let (window_info, frozen) = if let Some(conn) = self.ensure_atspi() {
            atspi_capture_app_window(conn, &target_app, requested_wid, max_elements, &mut traversal)
        } else {
            let win = fallback_wmctrl_windows(Some(target_app.pid))
                .into_iter()
                .next()
                .unwrap_or(WindowInfo {
                    index: 0,
                    window_id: target_app.pid as u64,
                    pid: target_app.pid,
                    title: target_app.name.clone(),
                    subrole: None,
                    text_preview: None,
                    bounds: [0, 0, 1920, 1080],
                    main: true,
                    focused: target_app.active,
                    onscreen: true,
                    window_id_fallback: false,
                });
            (win, Vec::new())
        };

        if frozen.len() >= max_elements {
            traversal.mark("element limit reached; narrow the window or use a screenshot");
        }
        let truncated = traversal.truncated.is_some();
        let elements: Vec<AxElement> = frozen.iter().map(|f| f.meta.clone()).collect();
        let mut tree_text = render_ax_tree(&target_app, &window_info, &elements);
        append_truncation_note(&mut tree_text, traversal.truncated);
        let fingerprint = compute_fingerprint(&window_info, &elements);

        let mut screenshot = None;
        let mut non_actionable_reason = None;
        if params.include_screenshot {
            match self.capture_screenshot_linux(&window_info, params.max_image_edge) {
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
            target_app.pid,
            FrozenSnapshot {
                session_id: session_id.clone(),
                app: target_app.clone(),
                window: window_info.clone(),
                elements: frozen,
            },
        );

        Ok(CaptureResult {
            state_id,
            app: target_app,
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

        // 第 1 层：AT-SPI2 后台原生语义 Action.DoAction（在 Ubuntu GNOME Wayland 下无任何权限壁垒、不抢焦点！）
        if params.strategy != ActionStrategy::Event
            && params.mouse_button == MouseButton::Left
            && params.click_count <= 1
            && params.modifiers.trim().is_empty()
        {
            if let ActionTarget::Element { index } = params.target {
                let addr = self
                    .resolve_frozen_element(&params.session_id, params.state_id.as_deref(), index)?
                    .address
                    .clone();
                if let Some(conn) = self.ensure_atspi() {
                    if atspi_do_default_action(conn, &addr).is_ok() {
                        return Ok(());
                    }
                }
                if params.strategy == ActionStrategy::A11y {
                    return Err(DaemonError::new(
                        "action_unavailable",
                        format!("Element #{index} did not accept AT-SPI2 DoAction"),
                    ));
                }
            }
        }

        let (x, y) = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.target,
        )?;
        self.send_pointer_click(x, y, params.mouse_button, params.click_count.max(1))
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
        self.send_pointer_drag(from, to)
    }

    fn scroll(&mut self, params: ScrollParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(params.strategy, params.app_ref.as_ref())?;
        let (x, y) = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.target,
        )?;
        self.send_pointer_scroll(x, y, params.scroll_direction, params.scroll_amount)
    }

    fn set_value(&mut self, params: SetValueParams) -> Result<(), DaemonError> {
        if let ActionTarget::Element { index } = params.target {
            let addr = self
                .resolve_frozen_element(&params.session_id, params.state_id.as_deref(), index)?
                .address
                .clone();
            // 第 2 层：AT-SPI2 EditableText.SetTextContents 后台直写
            if let Some(conn) = self.ensure_atspi() {
                if atspi_set_text_contents(conn, &addr, &params.value).is_ok() {
                    return Ok(());
                }
                let _ = atspi_grab_focus(conn, &addr);
            }
            if params.strategy == ActionStrategy::A11y {
                return Err(DaemonError::new(
                    "not_settable",
                    format!("Element #{index} does not implement AT-SPI2 EditableText"),
                ));
            }
        }
        let (x, y) = self.resolve_target_point(
            &params.session_id,
            params.state_id.as_deref(),
            &params.target,
        )?;
        self.assert_target_frontmost_for_keyboard_fallback(
            &params.session_id,
            params.state_id.as_deref(),
            params.app_ref.as_ref(),
            "set_value",
        )?;
        // 点击失败时不能继续发送全选 / 粘贴（焦点未落到目标控件），如实返回
        self.send_pointer_click(x, y, MouseButton::Left, 1)?;
        thread::sleep(Duration::from_millis(30));
        self.send_key_chord("ctrl+a", 1, None)
            .map_err(|e| e.with_action_sent(true))?;
        thread::sleep(Duration::from_millis(20));
        with_preserved_clipboard(&params.value, || self.send_key_chord("ctrl+v", 1, None))
    }

    fn select_text(&mut self, params: SelectTextParams) -> Result<(), DaemonError> {
        if let ActionTarget::Element { index } = params.target {
            let el = self.resolve_frozen_element(
                &params.session_id,
                params.state_id.as_deref(),
                index,
            )?;
            let addr = el.address.clone();
            let (start, end) = match params.text_range {
                Some([s, len]) => (s as i32, (s + len) as i32),
                None => (
                    0,
                    el.meta
                        .value
                        .as_deref()
                        .map(|v| v.chars().count() as i32)
                        .unwrap_or(0),
                ),
            };
            if let Some(conn) = self.ensure_atspi() {
                if atspi_set_selection(conn, &addr, start, end).is_ok() {
                    return Ok(());
                }
            }
            return Err(DaemonError::new(
                "not_selectable",
                format!("Element #{index} does not support AT-SPI2 Text.SetSelection"),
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
            if let ActionTarget::Element { index } = target {
                if let Ok(el) =
                    self.resolve_frozen_element(&params.session_id, params.state_id.as_deref(), *index)
                {
                    let addr = el.address.clone();
                    if let Some(conn) = self.ensure_atspi() {
                        let _ = atspi_grab_focus(conn, &addr);
                    }
                }
            } else if let Ok((x, y)) = self.resolve_target_point(
                &params.session_id,
                params.state_id.as_deref(),
                target,
            ) {
                let _ = self.send_pointer_click(x, y, MouseButton::Left, 1);
                thread::sleep(Duration::from_millis(25));
            }
        }
        self.send_type_text(&params.text)
    }

    fn key(&mut self, params: KeyParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(params.strategy, params.app_ref.as_ref())?;
        self.send_key_chord(&params.text, params.repeat, params.hold_seconds)
    }

    fn paste(&mut self, params: PasteParams) -> Result<(), DaemonError> {
        self.assert_foreground_if_event(ActionStrategy::Event, params.app_ref.as_ref())?;
        with_preserved_clipboard(&params.text, || self.send_key_chord("ctrl+v", 1, None))
    }

    fn perform_action(&mut self, params: PerformActionParams) -> Result<(), DaemonError> {
        if let ActionTarget::Element { index } = params.target {
            let addr = self
                .resolve_frozen_element(&params.session_id, params.state_id.as_deref(), index)?
                .address
                .clone();
            if let Some(conn) = self.ensure_atspi() {
                if params.action.eq_ignore_ascii_case("focus") {
                    if atspi_grab_focus(conn, &addr).is_ok() {
                        return Ok(());
                    }
                }
                if atspi_do_named_action(conn, &addr, &params.action).is_ok() {
                    return Ok(());
                }
            }
            return Err(DaemonError::new(
                "action_unavailable",
                format!("Element #{index} failed AT-SPI2 action '{}'", params.action),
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

// ─────────────────────────── AT-SPI2 纯 Rust D-Bus 客户端 ───────────────────────────

/// 会话总线连接：设置 D-Bus method timeout，防止无响应的服务让 daemon 永久阻塞。
fn connect_session_bus() -> Option<DbusConnection> {
    zbus::blocking::connection::Builder::session()
        .ok()?
        .method_timeout(DBUS_METHOD_TIMEOUT)
        .build()
        .ok()
}

/// AT-SPI 总线连接。修复原因（v4.2.1）：旧实现未设置 method timeout，任意一个卡死的
/// 应用（Accessible 接口不回复）都会让整次遍历永久阻塞，最终被 JS 层 25s 超时杀掉 daemon。
fn connect_atspi(session_bus: Option<&DbusConnection>) -> Option<DbusConnection> {
    if let Ok(addr) = env::var("AT_SPI_BUS_ADDRESS") {
        if !addr.trim().is_empty() {
            if let Ok(conn) = zbus::blocking::connection::Builder::address(addr.as_str())
                .map(|b| b.method_timeout(DBUS_METHOD_TIMEOUT))
                .and_then(|b| b.build())
            {
                return Some(conn);
            }
        }
    }
    let bus = session_bus?;
    let proxy = Proxy::new(bus, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus").ok()?;
    let addr: String = proxy.call("GetAddress", &()).ok()?;
    if addr.trim().is_empty() {
        return None;
    }
    zbus::blocking::connection::Builder::address(addr.as_str())
        .ok()?
        .method_timeout(DBUS_METHOD_TIMEOUT)
        .build()
        .ok()
}

fn is_valid_atspi_child(bus: &str, path: &str) -> bool {
    !bus.is_empty() && !path.is_empty() && path != "/org/a11y/atspi/null"
}

/// 读取子节点：优先 `GetChildren` 一次批量返回 `a(so)`（每节点 1 次 D-Bus 往返，旧实现是
/// 1 + N 次），失败时回退逐个 `GetChildAtIndex`。超过 MAX_CHILDREN_PER_NODE 的部分不遍历，
/// 并在 traversal 上标记截断（修复原因：旧实现 clamp(0, 80) 静默截断，模型看不到后半部分控件）。
fn atspi_children(conn: &DbusConnection, addr: &AtspiAddress, traversal: &mut Traversal) -> Vec<AtspiAddress> {
    if traversal.expired() {
        return Vec::new();
    }
    let Ok(proxy) = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Accessible",
    ) else {
        return Vec::new();
    };
    if let Ok(children) = proxy.call::<_, _, Vec<(String, OwnedObjectPath)>>("GetChildren", &()) {
        if children.len() > MAX_CHILDREN_PER_NODE as usize {
            traversal.mark("a node has more children than the per-node limit");
        }
        return children
            .into_iter()
            .take(MAX_CHILDREN_PER_NODE as usize)
            .filter(|(bus, path)| is_valid_atspi_child(bus, path.as_str()))
            .map(|(bus, path)| AtspiAddress {
                bus_name: bus,
                object_path: path.to_string(),
            })
            .collect();
    }
    let Ok(count) = proxy.get_property::<i32>("ChildCount") else {
        return Vec::new();
    };
    if count > MAX_CHILDREN_PER_NODE {
        traversal.mark("a node has more children than the per-node limit");
    }
    let capped = count.clamp(0, MAX_CHILDREN_PER_NODE);
    let mut out = Vec::with_capacity(capped as usize);
    for i in 0..capped {
        if traversal.expired() {
            break;
        }
        if let Ok((bus, path)) = proxy.call::<_, _, (String, OwnedObjectPath)>("GetChildAtIndex", &(i,)) {
            if is_valid_atspi_child(&bus, path.as_str()) {
                out.push(AtspiAddress {
                    bus_name: bus,
                    object_path: path.to_string(),
                });
            }
        }
    }
    out
}

fn atspi_name(conn: &DbusConnection, addr: &AtspiAddress) -> Option<String> {
    let proxy = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Accessible",
    )
    .ok()?;
    let name: String = proxy.get_property("Name").ok()?;
    let trimmed = name.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn atspi_description(conn: &DbusConnection, addr: &AtspiAddress) -> Option<String> {
    let proxy = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Accessible",
    )
    .ok()?;
    let desc: String = proxy.get_property("Description").ok()?;
    let trimmed = desc.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn atspi_role_name(conn: &DbusConnection, addr: &AtspiAddress) -> String {
    let Ok(proxy) = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Accessible",
    ) else {
        return "unknown".into();
    };
    let role: String = proxy
        .call("GetRoleName", &())
        .unwrap_or_else(|_| "unknown".into());
    normalize_atspi_role(&role)
}

fn normalize_atspi_role(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "push button" | "button" => "button".into(),
        "toggle button" => "togglebutton".into(),
        "text" | "entry" | "password text" => "textfield".into(),
        "check box" => "checkbox".into(),
        "radio button" => "radiobutton".into(),
        "combo box" => "combobox".into(),
        "menu item" | "check menu item" | "radio menu item" => "menuitem".into(),
        "page tab" => "tab".into(),
        "link" => "link".into(),
        "label" | "static" => "statictext".into(),
        "list item" => "listitem".into(),
        "tree item" => "treeitem".into(),
        "table cell" => "cell".into(),
        "scroll pane" => "scrollarea".into(),
        "slider" => "slider".into(),
        "spin button" => "spinbutton".into(),
        other => other.replace(' ', ""),
    }
}

fn atspi_pid(conn: &DbusConnection, bus_name: &str) -> u32 {
    let Ok(proxy) = Proxy::new(
        conn,
        "org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
    ) else {
        return 0;
    };
    proxy
        .call::<_, _, u32>("GetConnectionUnixProcessID", &(bus_name,))
        .unwrap_or(0)
}

fn atspi_get_extents(conn: &DbusConnection, addr: &AtspiAddress) -> Option<Bounds> {
    let proxy = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Component",
    )
    .ok()?;
    let (x, y, w, h): (i32, i32, i32, i32) = proxy.call("GetExtents", &(0u32,)).ok()?;
    Some(Bounds {
        x,
        y,
        width: w,
        height: h,
    })
}

fn atspi_get_text(conn: &DbusConnection, addr: &AtspiAddress) -> Option<String> {
    let proxy = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Text",
    )
    .ok()?;
    let count: i32 = proxy.get_property("CharacterCount").ok()?;
    if count <= 0 {
        return None;
    }
    let text: String = proxy.call("GetText", &(0i32, count.min(400))).ok()?;
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

fn atspi_get_actions(conn: &DbusConnection, addr: &AtspiAddress) -> Vec<String> {
    let Ok(proxy) = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Action",
    ) else {
        return Vec::new();
    };
    let Ok(actions) = proxy.call::<_, _, Vec<(String, String, String)>>("GetActions", &()) else {
        return Vec::new();
    };
    actions
        .into_iter()
        .map(|(name, _, _)| name)
        .filter(|n| !n.trim().is_empty())
        .collect()
}

/// 读取 AT-SPI 状态集。位索引按 at-spi2-core `AtspiStateType` 解码（见 linux_support::atspi_state）。
/// 读取失败时按「可用、未聚焦、不可编辑」处理，与旧行为一致，不误报 disabled。
fn atspi_get_states(conn: &DbusConnection, addr: &AtspiAddress) -> AtspiStates {
    let fallback = AtspiStates {
        enabled: true,
        ..AtspiStates::default()
    };
    let Ok(proxy) = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Accessible",
    ) else {
        return fallback;
    };
    let Ok(bits) = proxy.call::<_, _, Vec<u32>>("GetState", &()) else {
        return fallback;
    };
    decode_atspi_states(&bits)
}

fn atspi_do_default_action(conn: &DbusConnection, addr: &AtspiAddress) -> Result<(), String> {
    let proxy = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Action",
    )
    .map_err(|e| e.to_string())?;
    let ok: bool = proxy.call("DoAction", &(0i32,)).map_err(|e| e.to_string())?;
    if ok {
        Ok(())
    } else {
        Err("DoAction returned false".into())
    }
}

fn atspi_do_named_action(
    conn: &DbusConnection,
    addr: &AtspiAddress,
    wanted: &str,
) -> Result<(), String> {
    let proxy = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Action",
    )
    .map_err(|e| e.to_string())?;
    let actions: Vec<(String, String, String)> =
        proxy.call("GetActions", &()).map_err(|e| e.to_string())?;
    let lower = wanted.trim().to_ascii_lowercase();
    let idx = actions
        .iter()
        .position(|(name, _, _)| name.to_ascii_lowercase() == lower)
        .or_else(|| {
            if lower == "press" || lower == "click" {
                (!actions.is_empty()).then_some(0)
            } else {
                None
            }
        })
        .ok_or_else(|| format!("Action '{wanted}' not advertised"))?;
    let ok: bool = proxy
        .call("DoAction", &(idx as i32,))
        .map_err(|e| e.to_string())?;
    if ok {
        Ok(())
    } else {
        Err("DoAction returned false".into())
    }
}

fn atspi_set_text_contents(
    conn: &DbusConnection,
    addr: &AtspiAddress,
    text: &str,
) -> Result<(), String> {
    let proxy = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.EditableText",
    )
    .map_err(|e| e.to_string())?;
    let ok: bool = proxy
        .call("SetTextContents", &(text,))
        .map_err(|e| e.to_string())?;
    if ok {
        Ok(())
    } else {
        Err("SetTextContents returned false".into())
    }
}

fn atspi_set_selection(
    conn: &DbusConnection,
    addr: &AtspiAddress,
    start: i32,
    end: i32,
) -> Result<(), String> {
    let proxy = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Text",
    )
    .map_err(|e| e.to_string())?;
    let ok: bool = proxy
        .call("SetSelection", &(0i32, start, end))
        .map_err(|e| e.to_string())?;
    if ok {
        Ok(())
    } else {
        Err("SetSelection returned false".into())
    }
}

fn atspi_grab_focus(conn: &DbusConnection, addr: &AtspiAddress) -> Result<(), String> {
    let proxy = Proxy::new(
        conn,
        addr.bus_name.as_str(),
        addr.object_path.as_str(),
        "org.a11y.atspi.Component",
    )
    .map_err(|e| e.to_string())?;
    let _: bool = proxy.call("GrabFocus", &()).map_err(|e| e.to_string())?;
    Ok(())
}

fn atspi_root_address() -> AtspiAddress {
    AtspiAddress {
        bus_name: "org.a11y.atspi.Registry".into(),
        object_path: "/org/a11y/atspi/accessible/root".into(),
    }
}

fn atspi_list_apps(conn: &DbusConnection, traversal: &mut Traversal) -> Vec<AppInfo> {
    let mut apps = Vec::new();
    let mut seen = HashMap::new();
    for app_addr in atspi_children(conn, &atspi_root_address(), traversal) {
        if traversal.expired() {
            break;
        }
        let pid = atspi_pid(conn, &app_addr.bus_name);
        if pid == 0 || seen.contains_key(&pid) {
            continue;
        }
        let name = atspi_name(conn, &app_addr);
        let windows = atspi_children(conn, &app_addr, traversal);
        let active = windows.iter().any(|w| atspi_get_states(conn, w).active);
        seen.insert(pid, true);
        apps.push(AppInfo {
            pid,
            name,
            bundle_id: Some(app_addr.bus_name),
            active,
        });
    }
    apps
}

fn atspi_list_windows(
    conn: &DbusConnection,
    filter_pid: Option<u32>,
    traversal: &mut Traversal,
) -> Vec<WindowInfo> {
    let mut out = Vec::new();
    for app_addr in atspi_children(conn, &atspi_root_address(), traversal) {
        if traversal.expired() {
            break;
        }
        let pid = atspi_pid(conn, &app_addr.bus_name);
        if let Some(want) = filter_pid {
            if pid != want {
                continue;
            }
        }
        for (idx, win_addr) in atspi_children(conn, &app_addr, traversal).into_iter().enumerate() {
            let title = atspi_name(conn, &win_addr);
            let b = atspi_get_extents(conn, &win_addr).unwrap_or(Bounds {
                x: 0,
                y: 0,
                width: 0,
                height: 0,
            });
            let states = atspi_get_states(conn, &win_addr);
            let (focused, active) = (states.focused, states.active);
            let wid = (pid as u64) * 1000 + (idx as u64) + 1;
            let row_idx = out.len();
            out.push(WindowInfo {
                index: row_idx,
                window_id: wid,
                pid,
                title,
                subrole: None,
                text_preview: None,
                bounds: [b.x, b.y, b.width, b.height],
                main: idx == 0 || active,
                focused: focused || active,
                onscreen: b.width > 0 && b.height > 0,
                window_id_fallback: false,
            });
        }
    }
    out
}

fn atspi_capture_app_window(
    conn: &DbusConnection,
    app: &AppInfo,
    requested_wid: Option<u64>,
    max_elements: usize,
    traversal: &mut Traversal,
) -> (WindowInfo, Vec<FrozenElement>) {
    let mut app_addr_found = None;
    for candidate in atspi_children(conn, &atspi_root_address(), traversal) {
        if atspi_pid(conn, &candidate.bus_name) == app.pid {
            app_addr_found = Some(candidate);
            break;
        }
    }

    let Some(app_addr) = app_addr_found else {
        return (
            WindowInfo {
                index: 0,
                window_id: app.pid as u64,
                pid: app.pid,
                title: app.name.clone(),
                subrole: None,
                text_preview: None,
                bounds: [0, 0, 1920, 1080],
                main: true,
                focused: app.active,
                onscreen: true,
                window_id_fallback: requested_wid.is_some(),
            },
            Vec::new(),
        );
    };

    let win_addrs = atspi_children(conn, &app_addr, traversal);
    let mut chosen: Option<(AtspiAddress, WindowInfo)> = None;
    let mut fallback = false;

    for (idx, w_addr) in win_addrs.iter().enumerate() {
        let wid = (app.pid as u64) * 1000 + (idx as u64) + 1;
        let title = atspi_name(conn, w_addr);
        let b = atspi_get_extents(conn, w_addr).unwrap_or(Bounds {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
        });
        let states = atspi_get_states(conn, w_addr);
        let (focused, active) = (states.focused, states.active);
        let info = WindowInfo {
            index: 0,
            window_id: wid,
            pid: app.pid,
            title,
            subrole: None,
            text_preview: None,
            bounds: [b.x, b.y, b.width, b.height],
            main: idx == 0 || active,
            focused: focused || active,
            onscreen: b.width > 0 && b.height > 0,
            window_id_fallback: false,
        };
        if let Some(want) = requested_wid {
            if wid == want {
                chosen = Some((w_addr.clone(), info));
                break;
            }
        } else if active || focused || chosen.is_none() {
            chosen = Some((w_addr.clone(), info));
            if active {
                break;
            }
        }
    }

    if chosen.is_none() && !win_addrs.is_empty() {
        fallback = requested_wid.is_some();
        let w_addr = win_addrs[0].clone();
        let b = atspi_get_extents(conn, &w_addr).unwrap_or(Bounds {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
        });
        chosen = Some((
            w_addr.clone(),
            WindowInfo {
                index: 0,
                window_id: (app.pid as u64) * 1000 + 1,
                pid: app.pid,
                title: atspi_name(conn, &w_addr),
                subrole: None,
                text_preview: None,
                bounds: [b.x, b.y, b.width, b.height],
                main: true,
                focused: app.active,
                onscreen: b.width > 0 && b.height > 0,
                window_id_fallback: fallback,
            },
        ));
    }

    let Some((win_addr, mut win_info)) = chosen else {
        return (
            WindowInfo {
                index: 0,
                window_id: app.pid as u64,
                pid: app.pid,
                title: app.name.clone(),
                subrole: None,
                text_preview: None,
                bounds: [0, 0, 1920, 1080],
                main: true,
                focused: app.active,
                onscreen: true,
                window_id_fallback: requested_wid.is_some(),
            },
            Vec::new(),
        );
    };
    win_info.window_id_fallback = fallback;

    let mut frozen = Vec::new();
    collect_atspi_subtree(conn, &win_addr, 0, max_elements, &mut frozen, traversal);
    (win_info, frozen)
}

fn collect_atspi_subtree(
    conn: &DbusConnection,
    addr: &AtspiAddress,
    depth: usize,
    max_elements: usize,
    out: &mut Vec<FrozenElement>,
    traversal: &mut Traversal,
) {
    if out.len() >= max_elements || depth > 14 || traversal.expired() {
        return;
    }

    let kind = atspi_role_name(conn, addr);
    let title = atspi_name(conn, addr);
    let description = atspi_description(conn, addr);
    let value = atspi_get_text(conn, addr);
    let bounds = atspi_get_extents(conn, addr).unwrap_or(Bounds {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
    });
    let actions = atspi_get_actions(conn, addr);
    let states = atspi_get_states(conn, addr);
    let (focused, enabled, editable) = (states.focused, states.enabled, states.editable);

    let has_content = title.is_some() || value.is_some() || description.is_some();
    let has_bounds = bounds.width > 0 && bounds.height > 0;
    let is_noise = matches!(kind.as_str(), "filler" | "panel" | "grouping" | "section")
        && !has_content
        && actions.is_empty()
        && !editable;

    let emitted = depth > 0
        && has_bounds
        && !is_noise
        && (is_interactive_kind(&kind) || has_content || !actions.is_empty() || editable);

    if emitted {
        let idx = out.len();
        out.push(FrozenElement {
            address: addr.clone(),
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
                settable: editable,
                selectable: editable,
            },
        });
    }

    // 根节点 (depth == 0) 本身不输出，但其直接子节点深度必须从 1 开始；中间被剪枝的容器才保持当前缩进深度
    let next_depth = if depth == 0 || emitted { depth + 1 } else { depth };
    for child in atspi_children(conn, addr, traversal) {
        if out.len() >= max_elements || traversal.expired() {
            break;
        }
        collect_atspi_subtree(conn, &child, next_depth, max_elements, out, traversal);
    }
}

// ─────────────────────────── Wayland xdg-desktop-portal 截屏 ───────────────────────────

fn portal_screenshot(bus: &DbusConnection) -> Result<Vec<u8>, String> {
    let proxy = Proxy::new(
        bus,
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.Screenshot",
    )
    .map_err(|e| e.to_string())?;

    // 按 xdg-desktop-portal 规范：先用可预测的 handle_token 订阅 Response 信号再发起调用，
    // 防止 Portal 极快响应时先发信号导致 receive_signal 错过而永久阻塞。
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let token = format!("mcode_cua_{ts}");
    let sender = bus
        .unique_name()
        .map(|n| n.as_str().trim_start_matches(':').replace('.', "_"))
        .unwrap_or_else(|| "mcode".into());
    let expected_path = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");

    let req_proxy = Proxy::new(
        bus,
        "org.freedesktop.portal.Desktop",
        expected_path.as_str(),
        "org.freedesktop.portal.Request",
    )
    .map_err(|e| e.to_string())?;
    let stream = req_proxy
        .receive_signal("Response")
        .map_err(|e| e.to_string())?;

    // 修复原因（v4.2.1）：旧实现在调用线程上 stream.next() 无超时，portal 弹出交互框或
    // 后端无响应时 daemon 永久阻塞。改为后台线程等待信号，主线程最多等 PORTAL_RESPONSE_TIMEOUT。
    // 超时后后台线程可能继续阻塞在信号流上，直到该总线连接收到任何 Response/连接关闭；
    // 它不持有 daemon 状态，阻塞不会影响后续请求（后续请求使用新的 handle_token）。
    let (tx, rx) = mpsc::channel();
    let mut stream = stream;
    thread::spawn(move || {
        let _ = tx.send(stream.next());
    });

    let mut opts: HashMap<&str, ZValue<'_>> = HashMap::new();
    opts.insert("handle_token", ZValue::from(token.as_str()));
    opts.insert("interactive", ZValue::Bool(false));
    opts.insert("modal", ZValue::Bool(false));

    let _req_path: OwnedObjectPath = proxy
        .call("Screenshot", &("", opts))
        .map_err(|e| e.to_string())?;

    let msg = match rx.recv_timeout(PORTAL_RESPONSE_TIMEOUT) {
        Ok(Some(msg)) => msg,
        Ok(None) => return Err("Portal screenshot signal stream ended".to_string()),
        Err(_) => {
            return Err(format!(
                "Portal screenshot did not respond within {}s (the desktop may require interactive approval)",
                PORTAL_RESPONSE_TIMEOUT.as_secs()
            ))
        }
    };
    let (code, results): (u32, HashMap<String, OwnedValue>) =
        msg.body().deserialize().map_err(|e| e.to_string())?;
    if code != 0 {
        return Err(format!("Portal screenshot rejected/canceled (code={code})"));
    }
    let uri = results
        .get("uri")
        .and_then(|v| v.downcast_ref::<&str>().ok())
        .ok_or_else(|| "Portal screenshot response missing uri".to_string())?;
    // file:// URI 需要 percent-decode（如 ~/图片 被编码成 %E5%9B%BE%E7%89%87）
    let file_path = file_uri_to_path(uri)
        .ok_or_else(|| format!("Portal screenshot returned a non-local uri: {uri}"))?;
    let bytes = fs::read(&file_path).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&file_path);
    Ok(bytes)
}

fn encode_cropped_or_full_png(
    png_bytes: &[u8],
    window: &WindowInfo,
    max_edge: u32,
) -> Result<ScreenshotPayload, String> {
    let decoded = image::load_from_memory(png_bytes).map_err(|e| e.to_string())?;
    let rgba = decoded.to_rgba8();
    let (img_w, img_h) = rgba.dimensions();
    let [wx, wy, ww, wh] = window.bounds;

    // 若窗口坐标完整落在全屏截图中，精确裁剪至目标窗口区域，显著提高 AI 视觉清晰度并省 Token
    if ww > 10 && wh > 10 && wx >= 0 && wy >= 0 && (wx + ww) as u32 <= img_w && (wy + wh) as u32 <= img_h {
        let cropped = image::imageops::crop_imm(&rgba, wx as u32, wy as u32, ww as u32, wh as u32).to_image();
        let (cw, ch) = cropped.dimensions();
        return encode_rgba_screenshot(
            cropped.into_raw(),
            cw,
            ch,
            wx as f64,
            wy as f64,
            ww as f64,
            wh as f64,
            max_edge,
        )
        .map_err(|e| e.message);
    }

    encode_png_bytes(png_bytes, 0.0, 0.0, None, None, max_edge).map_err(|e| e.message)
}

// ─────────────────────────── 纯 Rust X11 (x11rb + XTest) ───────────────────────────

fn x11_capture_screenshot(
    conn: &RustConnection,
    screen_num: usize,
    window: &WindowInfo,
    max_edge: u32,
) -> Result<ScreenshotPayload, String> {
    let screen = &conn.setup().roots[screen_num];
    let root = screen.root;
    let sw = screen.width_in_pixels as i32;
    let sh = screen.height_in_pixels as i32;
    let [wx, wy, ww, wh] = window.bounds;

    let (cx, cy, cw, ch) = if ww > 10 && wh > 10 && wx >= 0 && wy >= 0 && wx + ww <= sw && wy + wh <= sh {
        (wx as i16, wy as i16, ww as u16, wh as u16)
    } else {
        (0i16, 0i16, screen.width_in_pixels, screen.height_in_pixels)
    };

    let reply = conn
        .get_image(ImageFormat::Z_PIXMAP, root, cx, cy, cw, ch, !0u32)
        .map_err(|e| e.to_string())?
        .reply()
        .map_err(|e| e.to_string())?;

    let w = cw as usize;
    let h = ch as usize;
    if reply.data.len() < w * h * 4 {
        return Err("X11 GetImage returned unexpected pixel format".into());
    }
    let mut rgba = vec![0u8; w * h * 4];
    for i in 0..(w * h) {
        let s = i * 4;
        rgba[s] = reply.data[s + 2];     // R
        rgba[s + 1] = reply.data[s + 1]; // G
        rgba[s + 2] = reply.data[s];     // B
        rgba[s + 3] = 255;               // A
    }
    encode_rgba_screenshot(
        rgba,
        cw as u32,
        ch as u32,
        cx as f64,
        cy as f64,
        cw as f64,
        ch as f64,
        max_edge,
    )
    .map_err(|e| e.message)
}

fn x11_click(
    conn: &RustConnection,
    screen_num: usize,
    x: i32,
    y: i32,
    button: MouseButton,
    click_count: u32,
) -> Result<(), String> {
    let root = conn.setup().roots[screen_num].root;
    let detail = match button {
        MouseButton::Left => 1u8,
        MouseButton::Middle => 2u8,
        MouseButton::Right => 3u8,
    };
    conn.xtest_fake_input(6, 0, 0, root, x as i16, y as i16, 0)
        .map_err(|e| e.to_string())?;
    for i in 0..click_count {
        conn.xtest_fake_input(4, detail, 0, root, 0, 0, 0)
            .map_err(|e| e.to_string())?;
        conn.xtest_fake_input(5, detail, 0, root, 0, 0, 0)
            .map_err(|e| e.to_string())?;
        conn.flush().map_err(|e| e.to_string())?;
        if i + 1 < click_count {
            thread::sleep(Duration::from_millis(25));
        }
    }
    Ok(())
}

fn x11_drag(
    conn: &RustConnection,
    screen_num: usize,
    from: (i32, i32),
    to: (i32, i32),
) -> Result<(), String> {
    let root = conn.setup().roots[screen_num].root;
    conn.xtest_fake_input(6, 0, 0, root, from.0 as i16, from.1 as i16, 0)
        .map_err(|e| e.to_string())?;
    conn.xtest_fake_input(4, 1, 0, root, 0, 0, 0)
        .map_err(|e| e.to_string())?;
    conn.flush().map_err(|e| e.to_string())?;
    thread::sleep(Duration::from_millis(30));

    for step in 1..=10 {
        let nx = from.0 + (to.0 - from.0) * step / 10;
        let ny = from.1 + (to.1 - from.1) * step / 10;
        conn.xtest_fake_input(6, 0, 0, root, nx as i16, ny as i16, 0)
            .map_err(|e| e.to_string())?;
        conn.flush().map_err(|e| e.to_string())?;
        thread::sleep(Duration::from_millis(12));
    }
    conn.xtest_fake_input(5, 1, 0, root, 0, 0, 0)
        .map_err(|e| e.to_string())?;
    conn.flush().map_err(|e| e.to_string())?;
    Ok(())
}

fn x11_scroll(
    conn: &RustConnection,
    screen_num: usize,
    x: i32,
    y: i32,
    button: u8,
    clicks: u32,
) -> Result<(), String> {
    let root = conn.setup().roots[screen_num].root;
    conn.xtest_fake_input(6, 0, 0, root, x as i16, y as i16, 0)
        .map_err(|e| e.to_string())?;
    for _ in 0..clicks {
        conn.xtest_fake_input(4, button, 0, root, 0, 0, 0)
            .map_err(|e| e.to_string())?;
        conn.xtest_fake_input(5, button, 0, root, 0, 0, 0)
            .map_err(|e| e.to_string())?;
    }
    conn.flush().map_err(|e| e.to_string())?;
    Ok(())
}

// ─────────────────────────── 兜底工具 ───────────────────────────

/// 修复原因：旧实现依赖外部 `which`，精简系统 / Flatpak / AppImage 环境没有 `which` 时
/// 所有工具都被判为不存在。改为遍历 PATH 检查可执行位。
fn command_exists(bin: &str) -> bool {
    find_executable_in_path(bin, env::var_os("PATH").as_deref()).is_some()
}

/// 运行一次外部输入工具并检查退出码；失败时返回带退出码与 stderr 摘要的原因。
fn run_input_tool(bin: &str, args: &[&str]) -> Result<(), String> {
    let mut cmd = Command::new(bin);
    cmd.args(args);
    command_status_detail(&mut cmd).map_err(|reason| format!("{bin}: {reason}"))
}

fn command_status_detail(cmd: &mut Command) -> Result<(), String> {
    let output = cmd.output().map_err(|e| format!("failed to start ({e})"))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let summary: String = stderr.trim().chars().take(200).collect();
    Err(format!(
        "exited with {}{}",
        output
            .status
            .code()
            .map(|c| format!("code {c}"))
            .unwrap_or_else(|| "a signal".to_string()),
        if summary.is_empty() { String::new() } else { format!(": {summary}") }
    ))
}

/// Linux 输入失败的统一错误：附 Wayland 环境提示（spec §4.9）。
fn linux_input_error(reason: &str, action_sent: bool) -> DaemonError {
    let wayland_hint = if env::var_os("WAYLAND_DISPLAY").is_some() {
        " On Wayland, native windows ignore xdotool/XTest: run ydotoold and install ydotool, or wtype for keys, or prefer accessibility element actions (strategy='a11y')."
    } else {
        ""
    };
    DaemonError::new(
        "action_unavailable",
        format!("Linux input failed: {reason}.{wayland_hint}"),
    )
    .with_action_sent(action_sent)
}

fn run_screenshot_tool(bin: &str, prefix_args: &[&str]) -> Result<Vec<u8>, String> {
    if !command_exists(bin) {
        return Err(format!("{bin} not installed"));
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let path: PathBuf = env::temp_dir().join(format!("mcode-cua-shot-{ts}.png"));
    let mut cmd = Command::new(bin);
    cmd.args(prefix_args);
    cmd.arg(&path);
    let ok = cmd.status().map(|s| s.success()).unwrap_or(false);
    let res = if ok {
        fs::read(&path).map_err(|e| e.to_string())
    } else {
        Err(format!("{bin} exited with failure"))
    };
    let _ = fs::remove_file(&path);
    res
}

fn fallback_wmctrl_apps() -> Vec<AppInfo> {
    let Ok(out) = Command::new("wmctrl").arg("-lp").output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut seen = HashMap::new();
    let mut apps = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }
        let Ok(pid) = cols[2].parse::<u32>() else {
            continue;
        };
        if seen.contains_key(&pid) {
            continue;
        }
        seen.insert(pid, true);
        apps.push(AppInfo {
            pid,
            name: Some(cols[4..].join(" ")),
            bundle_id: None,
            active: false,
        });
    }
    apps
}

fn fallback_wmctrl_windows(filter_pid: Option<u32>) -> Vec<WindowInfo> {
    let Ok(out) = Command::new("wmctrl").arg("-lpG").output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut wins = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 9 {
            continue;
        }
        let wid = u64::from_str_radix(cols[0].trim_start_matches("0x"), 16).unwrap_or(0);
        let pid = cols[2].parse::<u32>().unwrap_or(0);
        if let Some(want) = filter_pid {
            if pid != want {
                continue;
            }
        }
        let x = cols[3].parse::<i32>().unwrap_or(0);
        let y = cols[4].parse::<i32>().unwrap_or(0);
        let w = cols[5].parse::<i32>().unwrap_or(0);
        let h = cols[6].parse::<i32>().unwrap_or(0);
        let idx = wins.len();
        wins.push(WindowInfo {
            index: idx,
            window_id: wid,
            pid,
            title: Some(cols[8..].join(" ")),
            subrole: None,
            text_preview: None,
            bounds: [x, y, w, h],
            main: idx == 0,
            focused: idx == 0,
            onscreen: w > 0 && h > 0,
            window_id_fallback: false,
        });
    }
    wins
}

fn map_x11_key_name(key: &str) -> &str {
    match key {
        "return" | "enter" => "Return",
        "esc" | "escape" => "Escape",
        "tab" => "Tab",
        "space" => "space",
        "backspace" => "BackSpace",
        "delete" | "forward_delete" => "Delete",
        "up" => "Up",
        "down" => "Down",
        "left" => "Left",
        "right" => "Right",
        "home" => "Home",
        "end" => "End",
        "pageup" => "Page_Up",
        "pagedown" => "Page_Down",
        other => other,
    }
}
