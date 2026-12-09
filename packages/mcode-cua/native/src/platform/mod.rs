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

/// 剪贴板无痕保护工具：先备份用户原文本，执行粘贴动作，短暂等待目标应用读取后自动还原。
pub fn with_preserved_clipboard<F>(text: &str, trigger_paste: F) -> Result<(), DaemonError>
where
    F: FnOnce() -> Result<(), DaemonError>,
{
    let mut clipboard = arboard::Clipboard::new().map_err(|e| {
        DaemonError::new("internal", format!("Failed to open system clipboard: {e}"))
    })?;
    let previous = clipboard.get_text().ok();
    clipboard.set_text(text.to_string()).map_err(|e| {
        DaemonError::new("internal", format!("Failed to write system clipboard: {e}"))
    })?;
    std::thread::sleep(std::time::Duration::from_millis(25));
    let paste_res = trigger_paste();
    std::thread::sleep(std::time::Duration::from_millis(90));
    if let Some(prev) = previous {
        let _ = clipboard.set_text(prev);
    }
    paste_res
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
