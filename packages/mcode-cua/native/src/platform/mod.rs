use crate::protocol::{
    AppInfo, AppRef, CaptureAppParams, CaptureResult, ClickParams, DaemonError, DragParams,
    HealthResult, KeyParams, PasteParams, PerformActionParams, ScrollParams, SelectTextParams,
    SetValueParams, TypeParams, WindowInfo,
};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
mod linux;
pub mod linux_support;
pub mod snapshot_store;

pub trait NativePlatform {
    fn health(&mut self) -> Result<HealthResult, DaemonError>;
    fn request_access(&mut self) -> Result<HealthResult, DaemonError>;
    fn list_apps(&mut self) -> Result<Vec<AppInfo>, DaemonError>;
    fn list_windows(&mut self, app_ref: Option<&AppRef>) -> Result<Vec<WindowInfo>, DaemonError>;
    fn capture_app(&mut self, params: CaptureAppParams) -> Result<CaptureResult, DaemonError>;
    fn click(&mut self, params: ClickParams) -> Result<(), DaemonError>;
    fn drag(&mut self, params: DragParams) -> Result<(), DaemonError>;
    fn scroll(&mut self, params: ScrollParams) -> Result<(), DaemonError>;
    fn set_value(&mut self, params: SetValueParams) -> Result<(), DaemonError>;
    fn select_text(&mut self, params: SelectTextParams) -> Result<(), DaemonError>;
    fn type_text(&mut self, params: TypeParams) -> Result<(), DaemonError>;
    fn key(&mut self, params: KeyParams) -> Result<(), DaemonError>;
    fn paste(&mut self, params: PasteParams) -> Result<(), DaemonError>;
    fn perform_action(&mut self, params: PerformActionParams) -> Result<(), DaemonError>;
    fn release_session(&mut self, session_id: &str);
}

pub fn create_platform_backend() -> Box<dyn NativePlatform> {
    #[cfg(target_os = "macos")]
    {
        Box::new(macos::MacOsPlatform::new())
    }
    #[cfg(target_os = "windows")]
    {
        Box::new(windows::WindowsPlatform::new())
    }
    #[cfg(target_os = "linux")]
    {
        Box::new(linux::LinuxPlatform::new())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        panic!("Unsupported operating system for mcode-cua-daemon");
    }
}

/// 跨平台应用引用匹配：按 pid > bundle_id（精确/大小写无关）> name（精确 > 包含）排序。
pub fn find_matching_app<'a>(apps: &'a [AppInfo], app_ref: Option<&AppRef>) -> Option<&'a AppInfo> {
    let Some(r) = app_ref else {
        return apps.iter().find(|a| a.active).or_else(|| apps.first());
    };
    if let Some(pid) = r.pid {
        if let Some(found) = apps.iter().find(|a| a.pid == pid) {
            return Some(found);
        }
    }
    if let Some(bid) = r.bundle_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let lower = bid.to_ascii_lowercase();
        if let Some(found) = apps.iter().find(|a| {
            a.bundle_id
                .as_deref()
                .map(|b| b.to_ascii_lowercase() == lower)
                .unwrap_or(false)
        }) {
            return Some(found);
        }
    }
    if let Some(name) = r.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let lower = name.to_ascii_lowercase();
        if let Some(found) = apps.iter().find(|a| {
            a.name
                .as_deref()
                .map(|n| n.to_ascii_lowercase() == lower)
                .unwrap_or(false)
        }) {
            return Some(found);
        }
        if let Some(found) = apps.iter().find(|a| {
            a.name
                .as_deref()
                .map(|n| n.to_ascii_lowercase().contains(&lower))
                .unwrap_or(false)
                || a.bundle_id
                    .as_deref()
                    .map(|b| b.to_ascii_lowercase().contains(&lower))
                    .unwrap_or(false)
        }) {
            return Some(found);
        }
    }
    if r.pid.is_none() && r.bundle_id.is_none() && r.name.is_none() {
        return apps.iter().find(|a| a.active).or_else(|| apps.first());
    }
    None
}

pub const CLIPBOARD_RESTORE_DELAY_ENV: &str = "MCODE_CUA_CLIPBOARD_RESTORE_DELAY_MS";
pub const DEFAULT_CLIPBOARD_RESTORE_DELAY_MS: u64 = 350;
pub const MAX_CLIPBOARD_RESTORE_DELAY_MS: u64 = 5_000;

/// 解析恢复剪贴板前的等待时间（spec §4.10）：非法值回退默认，超过上限截断到上限。
pub fn clipboard_restore_delay_ms(raw: Option<&str>) -> u64 {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<u64>().ok())
        .map(|v| v.min(MAX_CLIPBOARD_RESTORE_DELAY_MS))
        .unwrap_or(DEFAULT_CLIPBOARD_RESTORE_DELAY_MS)
}

/// 剪贴板原内容快照：按原类型恢复。
enum ClipboardSnapshot {
    Text(String),
    Image(arboard::ImageData<'static>),
    Empty,
}

/// 剪贴板无痕保护工具：先备份用户原剪贴板（文本或图片），执行粘贴动作，等待目标应用读取后按原类型还原。
///
/// 修复原因（v4.2.1）：旧实现只备份 `get_text()`，用户剪贴板里是截图/图片时被覆盖后无法恢复；
/// 固定 90ms 等待对 Electron/Java 等慢速读取剪贴板的应用太短，还原发生在粘贴之前，
/// 粘贴进去的是用户原内容。等待改为默认 350ms，可经 MCODE_CUA_CLIPBOARD_RESTORE_DELAY_MS 调整。
pub fn with_preserved_clipboard<F>(text: &str, trigger_paste: F) -> Result<(), DaemonError>
where
    F: FnOnce() -> Result<(), DaemonError>,
{
    let mut clipboard = arboard::Clipboard::new().map_err(|e| {
        DaemonError::new("internal", format!("Failed to open system clipboard: {e}"))
    })?;
    let previous = match clipboard.get_text() {
        Ok(t) => ClipboardSnapshot::Text(t),
        Err(_) => match clipboard.get_image() {
            Ok(img) => ClipboardSnapshot::Image(img.to_owned_img()),
            Err(_) => ClipboardSnapshot::Empty,
        },
    };
    clipboard.set_text(text.to_string()).map_err(|e| {
        DaemonError::new("internal", format!("Failed to write system clipboard: {e}"))
    })?;
    std::thread::sleep(std::time::Duration::from_millis(25));
    let paste_res = trigger_paste();
    let delay = clipboard_restore_delay_ms(std::env::var(CLIPBOARD_RESTORE_DELAY_ENV).ok().as_deref());
    std::thread::sleep(std::time::Duration::from_millis(delay));
    match previous {
        ClipboardSnapshot::Text(prev) => {
            let _ = clipboard.set_text(prev);
        }
        ClipboardSnapshot::Image(img) => {
            let _ = clipboard.set_image(img);
        }
        ClipboardSnapshot::Empty => {
            let _ = clipboard.clear();
        }
    }
    paste_res
}

/// 判断目标 App 是否为当前前台 App（用于决定是否允许发送全局编辑按键）。
pub fn is_app_frontmost(apps: &[AppInfo], target_pid: u32) -> bool {
    apps.iter().any(|a| a.active && a.pid == target_pid)
}

/// 判断某种无障碍角色是否属于高价值交互控件（即使没有 title 也应保留）。
pub fn is_interactive_kind(kind: &str) -> bool {
    matches!(
        kind,
        "button"
            | "textfield"
            | "textarea"
            | "searchfield"
            | "combobox"
            | "checkbox"
            | "radiobutton"
            | "menuitem"
            | "menubutton"
            | "popupbutton"
            | "link"
            | "tab"
            | "slider"
            | "switch"
            | "incrementor"
            | "disclosuretriangle"
            | "row"
            | "cell"
            | "listitem"
            | "treeitem"
            | "toolbarbutton"
            | "edit"
            | "hyperlink"
            | "togglebutton"
            | "spinbutton"
            | "scrollarea"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipboard_restore_delay_defaults_and_clamps() {
        assert_eq!(clipboard_restore_delay_ms(None), DEFAULT_CLIPBOARD_RESTORE_DELAY_MS);
        assert_eq!(clipboard_restore_delay_ms(Some("")), DEFAULT_CLIPBOARD_RESTORE_DELAY_MS);
        assert_eq!(clipboard_restore_delay_ms(Some("abc")), DEFAULT_CLIPBOARD_RESTORE_DELAY_MS);
        assert_eq!(clipboard_restore_delay_ms(Some("-5")), DEFAULT_CLIPBOARD_RESTORE_DELAY_MS);
        assert_eq!(clipboard_restore_delay_ms(Some(" 800 ")), 800);
        assert_eq!(clipboard_restore_delay_ms(Some("999999")), MAX_CLIPBOARD_RESTORE_DELAY_MS);
        assert!(DEFAULT_CLIPBOARD_RESTORE_DELAY_MS > 90, "must be longer than the old 90ms");
    }

    #[test]
    fn frontmost_check_matches_active_pid_only() {
        let apps = vec![
            AppInfo { pid: 1, name: Some("A".into()), bundle_id: None, active: false },
            AppInfo { pid: 2, name: Some("B".into()), bundle_id: None, active: true },
        ];
        assert!(is_app_frontmost(&apps, 2));
        assert!(!is_app_frontmost(&apps, 1));
        assert!(!is_app_frontmost(&apps, 3));
    }
}
