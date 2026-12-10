#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

pub const DAEMON_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Deserialize)]
pub struct DaemonRequest {
    pub id: String,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Serialize)]
pub struct DaemonResponse {
    pub id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<DaemonErrorPayload>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DaemonErrorPayload {
    pub code: String,
    pub message: String,
    pub action_sent: bool,
}

#[derive(Debug, Clone)]
pub struct DaemonError {
    pub code: &'static str,
    pub message: String,
    pub action_sent: bool,
}

impl DaemonError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            action_sent: false,
        }
    }

    pub fn with_action_sent(mut self, action_sent: bool) -> Self {
        self.action_sent = action_sent;
        self
    }

    pub fn to_payload(&self) -> DaemonErrorPayload {
        DaemonErrorPayload {
            code: self.code.to_string(),
            message: self.message.clone(),
            action_sent: self.action_sent,
        }
    }
}

impl DaemonResponse {
    pub fn ok(id: String, result: Value) -> Self {
        Self {
            id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: String, error: DaemonError) -> Self {
        Self {
            id,
            ok: false,
            result: None,
            error: Some(error.to_payload()),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct AppRef {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub bundle_id: Option<String>,
    #[serde(default)]
    pub pid: Option<u32>,
    #[serde(default)]
    pub window_id: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppInfo {
    pub pid: u32,
    pub name: Option<String>,
    pub bundle_id: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowInfo {
    pub index: usize,
    pub window_id: u64,
    pub pid: u32,
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subrole: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_preview: Option<String>,
    pub bounds: [i32; 4],
    pub main: bool,
    pub focused: bool,
    pub onscreen: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub window_id_fallback: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AxElement {
    pub index: usize,
    pub kind: String,
    pub title: Option<String>,
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub actions: Vec<String>,
    pub bounds: Bounds,
    #[serde(default)]
    pub depth: usize,
    #[serde(default)]
    pub focused: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub settable: bool,
    #[serde(default)]
    pub selectable: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenshotPayload {
    pub png_base64: String,
    pub width: u32,
    pub height: u32,
    pub origin_x: f64,
    pub origin_y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureResult {
    pub state_id: String,
    pub app: AppInfo,
    pub window: WindowInfo,
    pub elements: Vec<AxElement>,
    pub tree_text: String,
    pub fingerprint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot: Option<ScreenshotPayload>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub non_actionable_reason: Option<String>,
    /// 树不完整（元素上限 / 子元素上限 / 遍历 deadline）；缺省省略，见 spec §3.2 capture_app。
    #[serde(default, skip_serializing_if = "is_false")]
    pub truncated: bool,
}

/// 在 tree_text 末尾追加截断说明，让模型知道需要缩小范围或改用截图。
pub fn append_truncation_note(tree_text: &mut String, reason: Option<&str>) {
    if let Some(reason) = reason {
        tree_text.push_str(&format!("\n(tree truncated: {reason})"));
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResult {
    pub version: String,
    pub platform: String,
    pub backend: String,
    pub ready: bool,
    pub accessibility: String,
    pub screen_recording: String,
    pub capabilities: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ActionTarget {
    Element { index: usize },
    Coordinate { x: f64, y: f64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionStrategy {
    Auto,
    A11y,
    Event,
}

impl Default for ActionStrategy {
    fn default() -> Self {
        Self::Auto
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

impl Default for MouseButton {
    fn default() -> Self {
        Self::Left
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScrollDirection {
    Up,
    Down,
    Left,
    Right,
}

#[derive(Debug, Deserialize)]
pub struct CaptureAppParams {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
    #[serde(default)]
    pub include_screenshot: bool,
    #[serde(default = "default_max_elements")]
    pub max_elements: usize,
    #[serde(default = "default_max_image_edge")]
    pub max_image_edge: u32,
}

fn default_max_elements() -> usize {
    450
}

fn default_max_image_edge() -> u32 {
    1568
}

#[derive(Debug, Deserialize)]
pub struct ClickParams {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub state_id: Option<String>,
    pub target: ActionTarget,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
    #[serde(default)]
    pub mouse_button: MouseButton,
    #[serde(default = "default_click_count")]
    pub click_count: u32,
    #[serde(default)]
    pub modifiers: String,
    #[serde(default)]
    pub strategy: ActionStrategy,
}

fn default_click_count() -> u32 {
    1
}

#[derive(Debug, Deserialize)]
pub struct DragParams {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub state_id: Option<String>,
    pub from_target: ActionTarget,
    pub to: ActionTarget,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
    #[serde(default)]
    pub modifiers: String,
    #[serde(default)]
    pub strategy: ActionStrategy,
}

#[derive(Debug, Deserialize)]
pub struct ScrollParams {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub state_id: Option<String>,
    pub target: ActionTarget,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
    pub scroll_direction: ScrollDirection,
    #[serde(default = "default_scroll_amount")]
    pub scroll_amount: f64,
    #[serde(default)]
    pub strategy: ActionStrategy,
}

fn default_scroll_amount() -> f64 {
    1.0
}

#[derive(Debug, Deserialize)]
pub struct SetValueParams {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub state_id: Option<String>,
    pub target: ActionTarget,
    pub value: String,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
    #[serde(default)]
    pub strategy: ActionStrategy,
}

#[derive(Debug, Deserialize)]
pub struct SelectTextParams {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub state_id: Option<String>,
    pub target: ActionTarget,
    #[serde(default)]
    pub text_range: Option<[usize; 2]>,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
}

#[derive(Debug, Deserialize)]
pub struct TypeParams {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub state_id: Option<String>,
    pub text: String,
    #[serde(default)]
    pub target: Option<ActionTarget>,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
    #[serde(default)]
    pub strategy: ActionStrategy,
}

#[derive(Debug, Deserialize)]
pub struct KeyParams {
    #[serde(default)]
    pub session_id: String,
    pub text: String,
    #[serde(default = "default_repeat")]
    pub repeat: u32,
    #[serde(default)]
    pub hold_seconds: Option<f64>,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
    #[serde(default)]
    pub strategy: ActionStrategy,
}

fn default_repeat() -> u32 {
    1
}

#[derive(Debug, Deserialize)]
pub struct PasteParams {
    #[serde(default)]
    pub session_id: String,
    pub text: String,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
}

#[derive(Debug, Deserialize)]
pub struct PerformActionParams {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub state_id: Option<String>,
    pub target: ActionTarget,
    pub action: String,
    #[serde(default)]
    pub app_ref: Option<AppRef>,
}

#[derive(Debug, Deserialize)]
pub struct ReleaseSessionParams {
    pub session_id: String,
}

/// 将采集到的无障碍元素渲染为紧凑、AI 友好的文本树。
pub fn render_ax_tree(app: &AppInfo, window: &WindowInfo, elements: &[AxElement]) -> String {
    let mut lines = Vec::with_capacity(elements.len() + 3);
    let app_name = app.name.as_deref().unwrap_or("Unknown");
    let bundle = app
        .bundle_id
        .as_deref()
        .map(|b| format!(" ({b})"))
        .unwrap_or_default();
    lines.push(format!(
        "app: {app_name}{bundle} pid={} active={}",
        app.pid, app.active
    ));
    let win_title = window.title.as_deref().unwrap_or("");
    let [wx, wy, ww, wh] = window.bounds;
    lines.push(format!(
        "window: id={} title={:?} bounds=[{wx},{wy},{ww},{wh}] main={} focused={}",
        window.window_id, win_title, window.main, window.focused
    ));

    if elements.is_empty() {
        lines.push("(no accessible elements found)".to_string());
        return lines.join("\n");
    }

    for el in elements {
        let indent = "  ".repeat(el.depth.min(8));
        let mut parts = Vec::with_capacity(6);
        parts.push(format!("{indent}[{}] {}", el.index, el.kind));
        if let Some(title) = &el.title {
            if !title.is_empty() {
                parts.push(format!("{:?}", truncate_str(title, 140)));
            }
        }
        if let Some(value) = &el.value {
            if !value.is_empty() {
                parts.push(format!("value={:?}", truncate_str(value, 160)));
            }
        }
        if el.title.is_none() {
            if let Some(desc) = &el.description {
                if !desc.is_empty() {
                    parts.push(format!("desc={:?}", truncate_str(desc, 120)));
                }
            }
        }
        if el.focused {
            parts.push("focused".to_string());
        }
        if !el.enabled {
            parts.push("disabled".to_string());
        }
        if !el.actions.is_empty() {
            parts.push(format!("actions=[{}]", el.actions.join(",")));
        }
        parts.push(format!(
            "@{},{},{},{}",
            el.bounds.x, el.bounds.y, el.bounds.width, el.bounds.height
        ));
        lines.push(parts.join(" "));
    }

    lines.join("\n")
}

/// 计算窗口语义结构指纹，用于精准输出 `[effect_evidence unchanged]`。
pub fn compute_fingerprint(window: &WindowInfo, elements: &[AxElement]) -> String {
    let mut hasher = DefaultHasher::new();
    window.window_id.hash(&mut hasher);
    window.title.hash(&mut hasher);
    window.bounds.hash(&mut hasher);
    elements.len().hash(&mut hasher);
    for el in elements {
        el.kind.hash(&mut hasher);
        el.title.hash(&mut hasher);
        el.value.hash(&mut hasher);
        el.focused.hash(&mut hasher);
        el.enabled.hash(&mut hasher);
        el.bounds.x.hash(&mut hasher);
        el.bounds.y.hash(&mut hasher);
        el.bounds.width.hash(&mut hasher);
        el.bounds.height.hash(&mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

pub fn truncate_str(input: &str, max_chars: usize) -> String {
    let mut chars = input.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{collected}…")
    } else {
        collected
    }
}

/// 标准化键位组合，返回 (修饰键集合, 主键小写名称)。
pub fn parse_key_chord(raw: &str) -> (Vec<String>, String) {
    let mut parts: Vec<String> = raw
        .split('+')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return (Vec::new(), String::new());
    }
    let main = parts.pop().unwrap_or_default();
    let mods = parts
        .into_iter()
        .map(|m| match m.as_str() {
            "command" | "cmd" | "super" | "super_l" | "super_r" | "meta" | "win" => {
                "cmd".to_string()
            }
            "control" | "ctrl" | "control_l" | "control_r" => "ctrl".to_string(),
            "option" | "alt" | "alt_l" | "alt_r" => "alt".to_string(),
            "shift" | "shift_l" | "shift_r" => "shift".to_string(),
            other => other.to_string(),
        })
        .collect();
    (mods, main)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_compact_tree_and_stable_fingerprint() {
        let app = AppInfo {
            pid: 42,
            name: Some("Notes".into()),
            bundle_id: Some("com.apple.Notes".into()),
            active: true,
        };
        let window = WindowInfo {
            index: 0,
            window_id: 1001,
            pid: 42,
            title: Some("Notes".into()),
            subrole: Some("AXStandardWindow".into()),
            text_preview: None,
            bounds: [10, 20, 800, 600],
            main: true,
            focused: true,
            onscreen: true,
            window_id_fallback: false,
        };
        let elements = vec![AxElement {
            index: 0,
            kind: "button".into(),
            title: Some("New Note".into()),
            value: None,
            description: None,
            actions: vec!["Press".into()],
            bounds: Bounds {
                x: 50,
                y: 60,
                width: 80,
                height: 28,
            },
            depth: 1,
            focused: false,
            enabled: true,
            settable: false,
            selectable: false,
        }];

        let tree = render_ax_tree(&app, &window, &elements);
        assert!(tree.contains("app: Notes (com.apple.Notes) pid=42 active=true"));
        assert!(tree.contains("[0] button \"New Note\" actions=[Press] @50,60,80,28"));

        let fp1 = compute_fingerprint(&window, &elements);
        let fp2 = compute_fingerprint(&window, &elements);
        assert_eq!(fp1, fp2);
    }

    #[test]
    fn parses_key_chords_consistently() {
        let (mods, key) = parse_key_chord("Control_L+Shift+Return");
        assert_eq!(mods, vec!["ctrl", "shift"]);
        assert_eq!(key, "return");
    }
}
