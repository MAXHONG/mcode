//! Linux 后端用到的纯函数（不依赖 zbus / x11rb），放在无 cfg 限制的模块里以便在任何主机上单测。

#![allow(dead_code)]

use std::path::{Path, PathBuf};

/// at-spi2-core `atspi/atspi-constants.h` 的 `AtspiStateType` 枚举位索引。
/// 修复原因（v4.2.1）：旧实现写成 EDITABLE=6、ENABLED=7、FOCUSED=11，实际分别是
/// DEFUNCT、EDITABLE、FOCUSABLE，导致 enabled/editable/focused 全部错位（spec §4.13）。
pub mod atspi_state {
    pub const ACTIVE: u32 = 1;
    pub const CHECKED: u32 = 4;
    pub const DEFUNCT: u32 = 6;
    pub const EDITABLE: u32 = 7;
    pub const ENABLED: u32 = 8;
    pub const FOCUSABLE: u32 = 11;
    pub const FOCUSED: u32 = 12;
    pub const SELECTABLE: u32 = 22;
    pub const SELECTED: u32 = 23;
    pub const SENSITIVE: u32 = 24;
    pub const SHOWING: u32 = 25;
    pub const VISIBLE: u32 = 30;
    pub const READ_ONLY: u32 = 43;
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AtspiStates {
    pub active: bool,
    pub checked: bool,
    pub defunct: bool,
    pub editable: bool,
    pub enabled: bool,
    pub focusable: bool,
    pub focused: bool,
    pub selectable: bool,
    pub selected: bool,
    pub showing: bool,
    pub visible: bool,
    pub read_only: bool,
}

/// `GetState` 返回的 `au` 是 64 位位集拆成的 32 位字数组（低位字在前）。
pub fn atspi_has_state(bits: &[u32], state: u32) -> bool {
    let word = (state / 32) as usize;
    let offset = state % 32;
    bits.get(word).map(|w| (w >> offset) & 1 == 1).unwrap_or(false)
}

pub fn decode_atspi_states(bits: &[u32]) -> AtspiStates {
    use atspi_state::*;
    let has = |s| atspi_has_state(bits, s);
    AtspiStates {
        active: has(ACTIVE),
        checked: has(CHECKED),
        defunct: has(DEFUNCT),
        editable: has(EDITABLE) && !has(READ_ONLY),
        // AT-SPI 惯例：ENABLED 与 SENSITIVE 通常成对出现；任一存在即视为可用，
        // 二者均缺失才判 disabled（部分 Qt/Electron 只设置其中之一）。
        enabled: has(ENABLED) || has(SENSITIVE),
        focusable: has(FOCUSABLE),
        focused: has(FOCUSED),
        selectable: has(SELECTABLE),
        selected: has(SELECTED),
        showing: has(SHOWING),
        visible: has(VISIBLE),
        read_only: has(READ_ONLY),
    }
}

/// 把 portal 返回的 `file://` URI 转成本地路径（percent-decode，支持 UTF-8 多字节）。
/// 修复原因：旧实现只 strip_prefix("file://")，中文目录（如 `~/图片`）被编码成 `%E5%9B%BE…`
/// 后直接读文件失败，Wayland 截图整体不可用（spec §4.12）。
pub fn file_uri_to_path(uri: &str) -> Option<PathBuf> {
    let rest = uri.strip_prefix("file://")?;
    // `file:///abs` 或 `file://localhost/abs`；其它主机名不是本地文件
    let path_part = if rest.starts_with('/') {
        rest
    } else if let Some(stripped) = rest.strip_prefix("localhost") {
        if !stripped.starts_with('/') {
            return None;
        }
        stripped
    } else {
        return None;
    };
    let decoded = percent_decode(path_part)?;
    Some(PathBuf::from(decoded))
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            // 截断的转义（如末尾 `%E`）由 get(..)? 返回 None。
            let hi = hex_value(*bytes.get(i + 1)?)?;
            let lo = hex_value(*bytes.get(i + 2)?)?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_value(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// 在 PATH 中查找可执行文件（不依赖外部 `which`）。
/// 修复原因：精简发行版 / Flatpak / AppImage 环境常常没有 `which`，旧实现因此把所有
/// 外部工具都判为不存在。
pub fn find_executable_in_path(bin: &str, path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    if bin.is_empty() {
        return None;
    }
    if bin.contains('/') {
        let p = Path::new(bin);
        return is_executable_file(p).then(|| p.to_path_buf());
    }
    let path_var = path_var?;
    std::env::split_paths(path_var)
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| dir.join(bin))
        .find(|candidate| is_executable_file(candidate))
}

#[cfg(unix)]
fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable_file(path: &Path) -> bool {
    std::fs::metadata(path).map(|m| m.is_file()).unwrap_or(false)
}

/// `hold_seconds` 上限（spec §4.9）：(0, 10]。
pub const MAX_HOLD_SECONDS: f64 = 10.0;

/// 校验并规范化 `hold_seconds`：None / 0 表示不按住；负数、NaN、超过上限返回错误信息。
pub fn normalize_hold_seconds(raw: Option<f64>) -> Result<Option<std::time::Duration>, String> {
    match raw {
        None => Ok(None),
        Some(v) if v == 0.0 => Ok(None),
        Some(v) if !v.is_finite() || v < 0.0 => Err(format!("hold_seconds must be a positive number (got {v})")),
        Some(v) if v > MAX_HOLD_SECONDS => Err(format!(
            "hold_seconds must be at most {MAX_HOLD_SECONDS} seconds (got {v})"
        )),
        Some(v) => Ok(Some(std::time::Duration::from_secs_f64(v))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bits_with(states: &[u32]) -> Vec<u32> {
        let mut bits = vec![0u32; 2];
        for s in states {
            bits[(*s / 32) as usize] |= 1 << (s % 32);
        }
        bits
    }

    #[test]
    fn decodes_atspi_state_bits_per_at_spi2_core_enum() {
        // 典型可编辑、获得焦点的输入框
        let s = decode_atspi_states(&bits_with(&[
            atspi_state::EDITABLE,
            atspi_state::ENABLED,
            atspi_state::SENSITIVE,
            atspi_state::FOCUSABLE,
            atspi_state::FOCUSED,
            atspi_state::SHOWING,
            atspi_state::VISIBLE,
        ]));
        assert!(s.editable && s.enabled && s.focused && s.focusable && s.showing && s.visible);
        assert!(!s.active && !s.defunct && !s.selected);
    }

    #[test]
    fn old_wrong_indices_no_longer_alias() {
        // 回归：旧实现把 bit6(DEFUNCT) 当 EDITABLE、bit7(EDITABLE) 当 ENABLED、bit11(FOCUSABLE) 当 FOCUSED
        let defunct_only = decode_atspi_states(&bits_with(&[6]));
        assert!(!defunct_only.editable && defunct_only.defunct);
        let focusable_only = decode_atspi_states(&bits_with(&[11]));
        assert!(focusable_only.focusable && !focusable_only.focused);
        let editable_only = decode_atspi_states(&bits_with(&[7]));
        assert!(editable_only.editable && !editable_only.enabled);
    }

    #[test]
    fn enabled_accepts_sensitive_and_read_only_blocks_editable() {
        assert!(decode_atspi_states(&bits_with(&[atspi_state::SENSITIVE])).enabled);
        assert!(!decode_atspi_states(&bits_with(&[atspi_state::SHOWING])).enabled);
        // READ_ONLY(43) 位于第二个 32 位字
        let ro = decode_atspi_states(&bits_with(&[atspi_state::EDITABLE, atspi_state::READ_ONLY]));
        assert!(ro.read_only && !ro.editable);
        assert!(atspi_has_state(&bits_with(&[43]), 43));
        assert!(!atspi_has_state(&[u32::MAX], 43), "missing second word means unset");
    }

    #[test]
    fn decodes_file_uris_with_percent_encoding() {
        assert_eq!(
            file_uri_to_path("file:///home/u/%E5%9B%BE%E7%89%87/Screenshot%20from%202026.png"),
            Some(PathBuf::from("/home/u/图片/Screenshot from 2026.png"))
        );
        assert_eq!(
            file_uri_to_path("file://localhost/tmp/a.png"),
            Some(PathBuf::from("/tmp/a.png"))
        );
        assert_eq!(file_uri_to_path("file:///tmp/plain.png"), Some(PathBuf::from("/tmp/plain.png")));
        assert_eq!(file_uri_to_path("file://otherhost/tmp/a.png"), None);
        assert_eq!(file_uri_to_path("https://x/y.png"), None);
        assert_eq!(file_uri_to_path("file:///bad%zz"), None);
        assert_eq!(file_uri_to_path("file:///trunc%E5"), None);
    }

    #[cfg(unix)]
    #[test]
    fn finds_executables_in_path_without_which() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("mcode-cua-path-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("fake-tool");
        let plain = dir.join("plain-file");
        std::fs::write(&exe, "#!/bin/sh\n").unwrap();
        std::fs::write(&plain, "data").unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::set_permissions(&plain, std::fs::Permissions::from_mode(0o644)).unwrap();
        let path_var = std::env::join_paths([dir.clone()]).unwrap();
        assert_eq!(find_executable_in_path("fake-tool", Some(&path_var)), Some(exe.clone()));
        assert_eq!(find_executable_in_path("plain-file", Some(&path_var)), None);
        assert_eq!(find_executable_in_path("missing-tool", Some(&path_var)), None);
        assert_eq!(find_executable_in_path("fake-tool", None), None);
        assert_eq!(find_executable_in_path(exe.to_str().unwrap(), None), Some(exe));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn validates_hold_seconds() {
        assert_eq!(normalize_hold_seconds(None), Ok(None));
        assert_eq!(normalize_hold_seconds(Some(0.0)), Ok(None));
        assert_eq!(
            normalize_hold_seconds(Some(1.5)),
            Ok(Some(std::time::Duration::from_millis(1500)))
        );
        assert!(normalize_hold_seconds(Some(-1.0)).is_err());
        assert!(normalize_hold_seconds(Some(f64::NAN)).is_err());
        assert!(normalize_hold_seconds(Some(10.5)).is_err());
        assert!(normalize_hold_seconds(Some(10.0)).is_ok());
    }
}
