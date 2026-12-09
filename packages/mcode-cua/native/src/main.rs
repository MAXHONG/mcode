mod image_util;
mod platform;
mod protocol;

use crate::platform::{create_platform_backend, NativePlatform};
use crate::protocol::{
    CaptureAppParams, ClickParams, DaemonError, DaemonRequest, DaemonResponse, DragParams,
    KeyParams, PasteParams, PerformActionParams, ReleaseSessionParams, ScrollParams,
    SelectTextParams, SetValueParams, TypeParams, DAEMON_VERSION,
};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-v") {
        println!("mcode-cua-daemon {DAEMON_VERSION}");
        return;
    }

    let mut backend = create_platform_backend();

    if args.iter().any(|a| a == "--health") {
        match backend.health() {
            Ok(h) => {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&h).unwrap_or_else(|_| "{}".into())
                );
            }
            Err(err) => {
                eprintln!("health check failed: {}", err.message);
                std::process::exit(1);
            }
        }
        return;
    }

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line_res in stdin.lock().lines() {
        let line = match line_res {
            Ok(l) => l,
            Err(err) => {
                eprintln!("[mcode-cua-daemon] stdin read error: {err}");
                break;
            }
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let response = match serde_json::from_str::<DaemonRequest>(trimmed) {
            Ok(req) => handle_request(backend.as_mut(), req),
            Err(err) => DaemonResponse::err(
                String::new(),
                DaemonError::new("invalid_request", format!("Invalid JSON request: {err}")),
            ),
        };

        if let Ok(serialized) = serde_json::to_string(&response) {
            if writeln!(out, "{serialized}").is_err() || out.flush().is_err() {
                break;
            }
        }
    }
}

fn handle_request(backend: &mut dyn NativePlatform, req: DaemonRequest) -> DaemonResponse {
    let id = req.id.clone();
    let result = dispatch(backend, &req.method, req.params);
    match result {
        Ok(val) => DaemonResponse::ok(id, val),
        Err(err) => DaemonResponse::err(id, err),
    }
}

fn dispatch(
    backend: &mut dyn NativePlatform,
    method: &str,
    params: Value,
) -> Result<Value, DaemonError> {
    match method {
        "health" => Ok(serde_json::to_value(backend.health()?)
            .map_err(|e| DaemonError::new("internal", e.to_string()))?),
        "request_access" => Ok(serde_json::to_value(backend.request_access()?)
            .map_err(|e| DaemonError::new("internal", e.to_string()))?),
        "list_apps" => Ok(serde_json::to_value(backend.list_apps()?)
            .map_err(|e| DaemonError::new("internal", e.to_string()))?),
        "list_windows" => {
            let app_ref = params
                .get("app_ref")
                .cloned()
                .map(serde_json::from_value)
                .transpose()
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid app_ref: {e}")))?;
            Ok(serde_json::to_value(backend.list_windows(app_ref.as_ref())?)
                .map_err(|e| DaemonError::new("internal", e.to_string()))?)
        }
        "capture_app" => {
            let parsed: CaptureAppParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid capture_app params: {e}")))?;
            Ok(serde_json::to_value(backend.capture_app(parsed)?)
                .map_err(|e| DaemonError::new("internal", e.to_string()))?)
        }
        "click" => {
            let parsed: ClickParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid click params: {e}")))?;
            backend.click(parsed)?;
            Ok(json!({ "ok": true }))
        }
        "drag" => {
            let parsed: DragParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid drag params: {e}")))?;
            backend.drag(parsed)?;
            Ok(json!({ "ok": true }))
        }
        "scroll" => {
            let parsed: ScrollParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid scroll params: {e}")))?;
            backend.scroll(parsed)?;
            Ok(json!({ "ok": true }))
        }
        "set_value" => {
            let parsed: SetValueParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid set_value params: {e}")))?;
            backend.set_value(parsed)?;
            Ok(json!({ "ok": true }))
        }
        "select_text" => {
            let parsed: SelectTextParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid select_text params: {e}")))?;
            backend.select_text(parsed)?;
            Ok(json!({ "ok": true }))
        }
        "type_text" => {
            let parsed: TypeParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid type_text params: {e}")))?;
            backend.type_text(parsed)?;
            Ok(json!({ "ok": true }))
        }
        "key" => {
            let parsed: KeyParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid key params: {e}")))?;
            backend.key(parsed)?;
            Ok(json!({ "ok": true }))
        }
        "paste" => {
            let parsed: PasteParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid paste params: {e}")))?;
            backend.paste(parsed)?;
            Ok(json!({ "ok": true }))
        }
        "perform_action" => {
            let parsed: PerformActionParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid perform_action params: {e}")))?;
            backend.perform_action(parsed)?;
            Ok(json!({ "ok": true }))
        }
        "release_session" => {
            let parsed: ReleaseSessionParams = serde_json::from_value(params)
                .map_err(|e| DaemonError::new("invalid_request", format!("Invalid release_session params: {e}")))?;
            backend.release_session(&parsed.session_id);
            Ok(json!({ "ok": true }))
        }
        _ => Err(DaemonError::new(
            "method_not_found",
            format!("Unknown daemon method: {method}"),
        )),
    }
}
