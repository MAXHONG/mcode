#![allow(dead_code)]

use crate::protocol::{DaemonError, ScreenshotPayload};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use image::imageops::FilterType;
use image::{ImageFormat, RgbaImage};
use std::io::Cursor;

/// 将 RGBA 原始帧按 max_edge 缩放并编码为 PNG + 精确坐标映射比例。
/// `logical_width` / `logical_height` 是目标窗口在全局屏幕坐标系中的逻辑宽高，
/// 用来精确计算 `scale_x = encoded_width / logical_width`，确保 Retina / HiDPI 下坐标 100% 精准。
pub fn encode_rgba_screenshot(
    rgba: Vec<u8>,
    pixel_width: u32,
    pixel_height: u32,
    origin_x: f64,
    origin_y: f64,
    logical_width: f64,
    logical_height: f64,
    max_edge: u32,
) -> Result<ScreenshotPayload, DaemonError> {
    if pixel_width == 0 || pixel_height == 0 {
        return Err(DaemonError::new(
            "element_unavailable",
            "Captured screenshot had zero dimensions",
        ));
    }
    let img = RgbaImage::from_raw(pixel_width, pixel_height, rgba).ok_or_else(|| {
        DaemonError::new("internal", "RGBA buffer length did not match dimensions")
    })?;

    let longest = pixel_width.max(pixel_height);
    let final_img = if max_edge > 0 && longest > max_edge {
        let ratio = max_edge as f64 / longest as f64;
        let new_w = ((pixel_width as f64 * ratio).round() as u32).max(1);
        let new_h = ((pixel_height as f64 * ratio).round() as u32).max(1);
        image::imageops::resize(&img, new_w, new_h, FilterType::Triangle)
    } else {
        img
    };

    let out_w = final_img.width();
    let out_h = final_img.height();
    let mut png_bytes = Vec::with_capacity((out_w * out_h) as usize);
    image::DynamicImage::ImageRgba8(final_img)
        .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .map_err(|e| DaemonError::new("internal", format!("PNG encoding failed: {e}")))?;

    let safe_logical_w = if logical_width > 0.0 {
        logical_width
    } else {
        pixel_width as f64
    };
    let safe_logical_h = if logical_height > 0.0 {
        logical_height
    } else {
        pixel_height as f64
    };

    Ok(ScreenshotPayload {
        png_base64: BASE64.encode(&png_bytes),
        width: out_w,
        height: out_h,
        origin_x,
        origin_y,
        scale_x: out_w as f64 / safe_logical_w,
        scale_y: out_h as f64 / safe_logical_h,
    })
}

/// 将已编码 PNG 字节按 max_edge 缩放并生成 ScreenshotPayload（常用于 Wayland Portal 等直接产出 PNG 文件的场景）。
pub fn encode_png_bytes(
    png_bytes: &[u8],
    origin_x: f64,
    origin_y: f64,
    logical_width: Option<f64>,
    logical_height: Option<f64>,
    max_edge: u32,
) -> Result<ScreenshotPayload, DaemonError> {
    let decoded = image::load_from_memory_with_format(png_bytes, ImageFormat::Png)
        .or_else(|_| image::load_from_memory(png_bytes))
        .map_err(|e| DaemonError::new("internal", format!("Failed to decode screenshot PNG: {e}")))?;
    let rgba = decoded.to_rgba8();
    let (w, h) = rgba.dimensions();
    encode_rgba_screenshot(
        rgba.into_raw(),
        w,
        h,
        origin_x,
        origin_y,
        logical_width.unwrap_or(w as f64),
        logical_height.unwrap_or(h as f64),
        max_edge,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scales_hidpi_rgba_and_preserves_coordinate_ratio() {
        // 模拟 Retina 2x 窗口：逻辑 1000x500，物理 2000x1000，缩放到最长边 1000
        let rgba = vec![255u8; 2000 * 1000 * 4];
        let payload =
            encode_rgba_screenshot(rgba, 2000, 1000, 100.0, 50.0, 1000.0, 500.0, 1000).unwrap();
        assert_eq!(payload.width, 1000);
        assert_eq!(payload.height, 500);
        assert!((payload.scale_x - 1.0).abs() < 1e-6);
        assert!((payload.scale_y - 1.0).abs() < 1e-6);
        assert!(!payload.png_base64.is_empty());
    }
}
