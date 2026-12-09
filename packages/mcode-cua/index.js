/**
 * Mcode Native Computer Use 运行时（跨平台：macOS / Windows / Linux X11 & Wayland）。
 *
 * 架构（见 docs/cua/2026-12-09-native-rust-cua-engine-spec.md）：
 * - 优先使用常驻原生 Rust 守护进程 `mcode-cua-daemon`（NDJSON over stdio），零冷启动、
 *   原生后台语义动作（AXPress / UIA Invoke / AT-SPI2 DoAction）、冻结原生句柄与 HiDPI 精准抓窗；
 * - 未预编译原生二进制的纯 JS 开发或单测环境，自动平滑降级到内置跨平台命令回退层；
 * - 100% 对齐 `apps/mcode-cli/packages/mcode-cua-plugin/scripts/computer-use-client.mjs` (v3 SDK)
 *   全部 14 个工具的参数与响应信封、增量树 Diff、effect_evidence、frame_id 坐标反算与安全不变量。
 */

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  NativeCuaDaemonClient,
  NativeDaemonError,
  resolveNativeDaemonBinaryPath,
} from "./runtime/daemon-client.js";
import { CUA_APP_ASSOCIATIONS_META_KEY } from "./host-display-contract.js";
import { renderTreeOrDelta } from "./runtime/tree-diff.js";

const execFileAsync = promisify(execFile);
const CMD_TIMEOUT_MS = 15_000;
const MAX_AX_ELEMENTS = 450;

// ─────────────────────────────── 通用响应与辅助工具 ───────────────────────────────

function jsonTextResult(payload, extra = {}) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    ...extra,
  };
}

function errorResult(code, message, options = {}) {
  const payload = {
    code,
    message,
    action_sent: options.actionSent === true,
    ...(options.dispatchStatus ? { dispatch_status: options.dispatchStatus } : {}),
  };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function normalizeAppRef(raw) {
  if (!raw) return undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    return trimmed.includes(".") && !/[\s/]/u.test(trimmed)
      ? { bundle_id: trimmed }
      : { name: trimmed };
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const out = {};
    if (typeof raw.name === "string" && raw.name.trim()) out.name = raw.name.trim();
    if (typeof raw.bundle_id === "string" && raw.bundle_id.trim()) out.bundle_id = raw.bundle_id.trim();
    if (typeof raw.pid === "number" && Number.isFinite(raw.pid)) out.pid = Math.trunc(raw.pid);
    if (typeof raw.window_id === "number" && Number.isFinite(raw.window_id)) {
      out.window_id = Math.trunc(raw.window_id);
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

function appScopeKey(app, window) {
  const idPart = app?.bundle_id || app?.name || String(app?.pid ?? "front");
  const winPart = window?.window_id !== undefined ? String(window.window_id) : "main";
  return `${idPart}::${winPart}`;
}

function appOwnerKey(app) {
  if (!app) return "";
  if (typeof app.pid === "number" && app.pid > 0) return `pid:${app.pid}`;
  if (typeof app.bundle_id === "string" && app.bundle_id.trim()) {
    return `bundle:${app.bundle_id.trim().toLowerCase()}`;
  }
  if (typeof app.name === "string" && app.name.trim()) {
    return `name:${app.name.trim().toLowerCase()}`;
  }
  return "";
}

function appRefMatchesOwner(appRef, frameApp) {
  if (!appRef || !frameApp) return true;
  if (typeof appRef.pid === "number" && typeof frameApp.pid === "number") {
    return appRef.pid === frameApp.pid;
  }
  if (appRef.bundle_id && frameApp.bundle_id) {
    return appRef.bundle_id.toLowerCase() === frameApp.bundle_id.toLowerCase();
  }
  if (appRef.name && frameApp.name) {
    const a = appRef.name.toLowerCase();
    const b = frameApp.name.toLowerCase();
    return a === b || b.includes(a) || a.includes(b);
  }
  return true;
}

function buildAppAssociationMeta(app) {
  if (!app) return undefined;
  const appKey =
    (typeof app.bundle_id === "string" && app.bundle_id.trim()) ||
    (typeof app.name === "string" && app.name.trim()) ||
    (typeof app.pid === "number" ? `pid:${app.pid}` : "");
  if (!appKey) return undefined;
  return {
    [CUA_APP_ASSOCIATIONS_META_KEY]: {
      mode: "primary",
      primary: {
        appKey,
        ...(typeof app.name === "string" && app.name.trim() ? { displayName: app.name.trim() } : {}),
      },
    },
  };
}

function normalizeMouseButton(raw) {
  const s = String(raw ?? "left").trim().toLowerCase();
  if (s === "right" || s === "r") return "right";
  if (s === "middle" || s === "m") return "middle";
  return "left";
}

function normalizeDirection(raw) {
  const s = String(raw ?? "down").trim().toLowerCase();
  if (s === "u" || s === "up") return "up";
  if (s === "d" || s === "down") return "down";
  if (s === "l" || s === "left") return "left";
  if (s === "r" || s === "right") return "right";
  return "down";
}

function normalizeStrategy(raw) {
  const s = String(raw ?? "auto").trim().toLowerCase();
  if (s === "a11y" || s === "event") return s;
  return "auto";
}

function lookupStateIdForApp(session, appRef) {
  if (!appRef) return session.latestStateId;
  if (typeof appRef.pid === "number") {
    const widKey = appRef.window_id !== undefined ? `pid:${appRef.pid}:w:${appRef.window_id}` : "";
    if (widKey && session.latestStateIdByApp.has(widKey)) return session.latestStateIdByApp.get(widKey);
    const pidKey = `pid:${appRef.pid}`;
    if (session.latestStateIdByApp.has(pidKey)) return session.latestStateIdByApp.get(pidKey);
  }
  if (appRef.bundle_id) {
    const bKey = `bundle:${appRef.bundle_id.toLowerCase()}`;
    if (session.latestStateIdByApp.has(bKey)) return session.latestStateIdByApp.get(bKey);
  }
  if (appRef.name) {
    const nKey = `name:${appRef.name.toLowerCase()}`;
    if (session.latestStateIdByApp.has(nKey)) return session.latestStateIdByApp.get(nKey);
  }
  return session.latestStateId;
}

function recordStateIdForApp(session, app, window, stateId) {
  session.latestStateId = stateId;
  if (!app) return;
  if (typeof app.pid === "number" && app.pid > 0) {
    session.latestStateIdByApp.set(`pid:${app.pid}`, stateId);
    if (window?.window_id !== undefined) {
      session.latestStateIdByApp.set(`pid:${app.pid}:w:${window.window_id}`, stateId);
    }
  }
  if (typeof app.bundle_id === "string" && app.bundle_id.trim()) {
    session.latestStateIdByApp.set(`bundle:${app.bundle_id.trim().toLowerCase()}`, stateId);
  }
  if (typeof app.name === "string" && app.name.trim()) {
    session.latestStateIdByApp.set(`name:${app.name.trim().toLowerCase()}`, stateId);
  }
}

/**
 * 解析 SDK 传入的 target（`{type:"element",index}` 或 `{type:"coordinate",x,y,frame_id?}`，
 * 亦兼容旧版 `coordinate: [x, y]` / `element_index`），并对栅格像素做精确 HiDPI 物理坐标反算。
 */
function resolveActionTarget(rawTarget, args, session, appRef) {
  const candidate = rawTarget ?? args?.target;
  const resolvedStateId = lookupStateIdForApp(session, appRef);

  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    if (candidate.type === "element" && Number.isInteger(candidate.index)) {
      return {
        target: { type: "element", index: candidate.index },
        stateId: resolvedStateId,
      };
    }
    if (
      candidate.type === "coordinate" &&
      typeof candidate.x === "number" &&
      typeof candidate.y === "number"
    ) {
      const mapped = mapFramePixelToScreen(
        candidate.x,
        candidate.y,
        candidate.frame_id,
        session,
        appRef,
      );
      if (mapped.error) return mapped;
      return {
        target: { type: "coordinate", x: mapped.x, y: mapped.y },
        stateId: resolvedStateId,
      };
    }
  }

  // 兼容旧式入参
  const legacyIndex = args?.element_index ?? args?.elementIndex ?? args?.index;
  if (typeof legacyIndex === "number" && Number.isInteger(legacyIndex)) {
    return {
      target: { type: "element", index: legacyIndex },
      stateId: resolvedStateId,
    };
  }
  const legacyCoord = Array.isArray(candidate) ? candidate : args?.coordinate;
  if (Array.isArray(legacyCoord) && legacyCoord.length === 2) {
    const mapped = mapFramePixelToScreen(
      Number(legacyCoord[0]),
      Number(legacyCoord[1]),
      args?.frame_id,
      session,
      appRef,
    );
    if (mapped.error) return mapped;
    return {
      target: { type: "coordinate", x: mapped.x, y: mapped.y },
      stateId: resolvedStateId,
    };
  }

  return { error: "Target must be { type: 'element', index } or { type: 'coordinate', x, y }", code: "invalid_request" };
}

function mapFramePixelToScreen(x, y, explicitFrameId, session, appRef) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { error: "Coordinate values must be finite numbers", code: "invalid_request" };
  }
  const frameId = explicitFrameId ?? session.latestActionableFrameId;
  if (!frameId) {
    // 允许未截过帧时直接使用屏幕坐标（兼容直接调用底层工具），仅在显式传了未知 frame_id 时 fail-closed
    if (explicitFrameId) {
      return {
        error: `Frame ${explicitFrameId} is no longer available in this session.`,
        code: "element_unavailable",
      };
    }
    return { x, y };
  }
  const frame = session.framesById.get(frameId);
  if (!frame) {
    return {
      error: `Frame ${frameId} has expired or been replaced; capture a fresh screenshot.`,
      code: "element_unavailable",
    };
  }
  if (!appRefMatchesOwner(appRef, frame.app)) {
    return {
      error: `frame_dispatch_identity_mismatch: frame ${frameId} belongs to ${frame.app?.name ?? frame.app?.pid}, not the requested app_ref.`,
      code: "element_unavailable",
    };
  }
  const scaleX = frame.scaleX > 0 ? frame.scaleX : 1;
  const scaleY = frame.scaleY > 0 ? frame.scaleY : 1;
  return {
    x: Math.round((frame.originX + x / scaleX) * 100) / 100,
    y: Math.round((frame.originY + y / scaleY) * 100) / 100,
  };
}

// ─────────────────────────────── 纯 JS 回退引擎（无原生二进制时兜底） ───────────────────────────────

async function runCmd(cmd, args, options = {}) {
  const { stdout } = await execFileAsync(cmd, args, {
    timeout: options.timeoutMs ?? CMD_TIMEOUT_MS,
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

async function commandExists(cmd) {
  const lookup = process.platform === "win32" ? "where" : "which";
  try {
    await runCmd(lookup, [cmd], { timeoutMs: 3_000 });
    return true;
  } catch {
    return false;
  }
}

async function fallbackListApps() {
  if (process.platform === "darwin") {
    try {
      const out = await runCmd("osascript", [
        "-e",
        'tell application "System Events" to get {name, unix id, bundle identifier, frontmost} of every application process whose background only is false',
      ]);
      const parts = out.trim().split(", ");
      const n = Math.floor(parts.length / 4);
      const apps = [];
      for (let i = 0; i < n; i += 1) {
        apps.push({
          name: parts[i]?.trim() || null,
          pid: Number(parts[n + i]) || 0,
          bundle_id: parts[2 * n + i]?.trim() || null,
          active: parts[3 * n + i]?.trim() === "true",
        });
      }
      return apps.filter((a) => a.pid > 0);
    } catch {
      return [];
    }
  }
  if (process.platform === "linux" && (await commandExists("wmctrl"))) {
    try {
      const out = await runCmd("wmctrl", ["-lp"]);
      const seen = new Map();
      for (const line of out.split("\n")) {
        const m = line.match(/^0x[0-9a-f]+\s+\S+\s+(\d+)\s+\S+\s+(.*)$/iu);
        if (!m) continue;
        const pid = Number(m[1]);
        if (!seen.has(pid)) {
          seen.set(pid, { pid, name: m[2].trim() || `pid-${pid}`, bundle_id: null, active: seen.size === 0 });
        }
      }
      return [...seen.values()];
    } catch {
      return [];
    }
  }
  if (process.platform === "win32") {
    try {
      const out = await runCmd("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object ProcessName, Id | ConvertTo-Json -Compress",
      ]);
      const parsed = JSON.parse(out.trim() || "[]");
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows.map((r, i) => ({
        pid: Number(r.Id) || 0,
        name: String(r.ProcessName || ""),
        bundle_id: String(r.ProcessName || ""),
        active: i === 0,
      }));
    } catch {
      return [];
    }
  }
  return [];
}

async function fallbackCaptureScreenshot() {
  const dir = await mkdtemp(join(tmpdir(), "mcode-cua-fb-"));
  const file = join(dir, "screen.png");
  try {
    if (process.platform === "darwin") {
      await runCmd("screencapture", ["-x", "-t", "png", file]);
    } else if (process.platform === "linux") {
      if (process.env.WAYLAND_DISPLAY && (await commandExists("grim"))) {
        try {
          await runCmd("grim", [file]);
        } catch {
          if (await commandExists("gnome-screenshot")) await runCmd("gnome-screenshot", ["-f", file]);
          else if (await commandExists("scrot")) await runCmd("scrot", [file]);
        }
      } else if (await commandExists("gnome-screenshot")) {
        await runCmd("gnome-screenshot", ["-f", file]);
      } else if (await commandExists("scrot")) {
        await runCmd("scrot", [file]);
      } else {
        throw new Error("No Linux screenshot tool found");
      }
    } else if (process.platform === "win32") {
      const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $bmp.Save('${file.replaceAll("'", "''")}',[System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()`;
      await runCmd("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps]);
    }
    const png = await readFile(file);
    return {
      png_base64: png.toString("base64"),
      width: 0,
      height: 0,
      origin_x: 0,
      origin_y: 0,
      scale_x: 1,
      scale_y: 1,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ─────────────────────────────── 统一跨平台运行时工厂 ───────────────────────────────

export function createComputerUseRuntime(options = {}) {
  const binaryPath = resolveNativeDaemonBinaryPath({ env: options.env });
  const daemon = binaryPath ? new NativeCuaDaemonClient(binaryPath) : null;

  /** @type {Map<string, any>} */
  const sessions = new Map();
  let activeLeaseOwner = null;

  function getSession(sessionId) {
    const id = sessionId || "default";
    let session = sessions.get(id);
    if (!session) {
      session = {
        sessionId: id,
        stateSeq: 0,
        latestStateId: undefined,
        latestStateIdByApp: new Map(),
        latestScopeKey: undefined,
        shownTreeByScope: new Map(),
        latestCaptureByScope: new Map(),
        mutatedScopes: new Set(),
        framesById: new Map(),
        latestActionableFrameId: undefined,
      };
      sessions.set(id, session);
    }
    return session;
  }

  function acquireLease(sessionId) {
    if (activeLeaseOwner && activeLeaseOwner !== sessionId) {
      return errorResult(
        "controller_busy",
        `Another Mcode Computer Use session owns control: ${activeLeaseOwner}`,
      );
    }
    activeLeaseOwner = sessionId;
    return undefined;
  }

  function releaseLease(sessionId) {
    if (activeLeaseOwner === sessionId) {
      activeLeaseOwner = null;
    }
  }

  async function runCapture(args, session, signal) {
    const appRef = normalizeAppRef(args.app_ref ?? args.app);
    const includeScreenshot = args.include_screenshot === true;
    const disableDiffing = args.disable_diffing === true;
    const treeShownToModel = args.tree_shown_to_model !== false;

    let capture;
    if (daemon) {
      capture = await daemon.call(
        "capture_app",
        {
          session_id: session.sessionId,
          ...(appRef ? { app_ref: appRef } : {}),
          include_screenshot: includeScreenshot,
          max_elements: MAX_AX_ELEMENTS,
          max_image_edge: 1568,
        },
        { signal },
      );
    } else {
      // 无原生二进制时的轻量回退，同样保持 100% v3 结构化契约
      const apps = await fallbackListApps();
      const matched =
        apps.find((a) => {
          if (!appRef) return a.active;
          if (appRef.pid && a.pid === appRef.pid) return true;
          if (appRef.bundle_id && a.bundle_id?.toLowerCase() === appRef.bundle_id.toLowerCase()) return true;
          if (appRef.name && a.name?.toLowerCase().includes(appRef.name.toLowerCase())) return true;
          return false;
        }) ?? apps[0];
      if (!matched) {
        return errorResult(
          "invalid_request",
          "target app is not running, and no installed application matched the given app_ref.",
        );
      }
      session.stateSeq += 1;
      const stateId = `fb-state-${session.stateSeq}-${randomUUID().slice(0, 8)}`;
      const windowInfo = {
        index: 0,
        window_id: appRef?.window_id ?? matched.pid,
        pid: matched.pid,
        title: matched.name,
        bounds: [0, 0, 1440, 900],
        main: true,
        focused: matched.active,
        onscreen: true,
      };
      let screenshot = undefined;
      let nonActionableReason = undefined;
      if (includeScreenshot) {
        try {
          screenshot = await fallbackCaptureScreenshot();
        } catch (err) {
          nonActionableReason = err instanceof Error ? err.message : String(err);
        }
      }
      capture = {
        state_id: stateId,
        app: matched,
        window: windowInfo,
        elements: [],
        tree_text: `app: ${matched.name ?? "Unknown"} pid=${matched.pid} active=${matched.active}\nwindow: id=${windowInfo.window_id} title=${JSON.stringify(windowInfo.title ?? "")}\n(native daemon unavailable; running JS fallback)`,
        fingerprint: `${matched.pid}:${windowInfo.window_id}:0`,
        screenshot,
        non_actionable_reason: nonActionableReason,
      };
    }

    const scopeKey = appScopeKey(capture.app, capture.window);
    const prevCapture = session.latestCaptureByScope.get(scopeKey);
    const prevShown = session.shownTreeByScope.get(scopeKey);

    // effect_evidence 检测：如果该窗口上次刚执行过变更动作，且本次观察指纹逐字节相同，附带告知块
    const unchangedAfterMutation =
      treeShownToModel &&
      session.mutatedScopes.has(scopeKey) &&
      prevCapture &&
      prevCapture.fingerprint === capture.fingerprint;
    if (treeShownToModel) {
      session.mutatedScopes.delete(scopeKey);
    }

    const diffResult = renderTreeOrDelta({
      fullTreeText: capture.tree_text,
      previousSnapshot: treeShownToModel ? prevShown : undefined,
      currentElements: capture.elements,
      currentWindow: capture.window,
      disableDiffing: disableDiffing || !treeShownToModel,
    });

    recordStateIdForApp(session, capture.app, capture.window, capture.state_id);
    session.latestScopeKey = scopeKey;
    session.latestCaptureByScope.set(scopeKey, {
      stateId: capture.state_id,
      fingerprint: capture.fingerprint,
      app: capture.app,
      window: capture.window,
      elements: capture.elements,
    });
    if (treeShownToModel) {
      session.shownTreeByScope.set(scopeKey, {
        stateId: capture.state_id,
        window: capture.window,
        elements: capture.elements,
      });
    }

    let frameId = undefined;
    if (capture.screenshot?.png_base64) {
      frameId = `frame-${randomUUID().slice(0, 12)}`;
      // 只保留最近 6 帧，避免长期运行内存堆积
      if (session.framesById.size >= 6) {
        const oldest = session.framesById.keys().next().value;
        if (oldest) session.framesById.delete(oldest);
      }
      session.framesById.set(frameId, {
        frameId,
        app: capture.app,
        window: capture.window,
        originX: Number(capture.screenshot.origin_x ?? 0),
        originY: Number(capture.screenshot.origin_y ?? 0),
        scaleX: Number(capture.screenshot.scale_x ?? 1),
        scaleY: Number(capture.screenshot.scale_y ?? 1),
        width: Number(capture.screenshot.width ?? 0),
        height: Number(capture.screenshot.height ?? 0),
      });
      session.latestActionableFrameId = frameId;
    }

    const structuredContent = {
      state_id: capture.state_id,
      app: capture.app,
      window: capture.window,
      elements: capture.elements,
      text: diffResult.text,
      snapshot_mode: diffResult.mode,
      ...(diffResult.baseStateId ? { base_state_id: diffResult.baseStateId } : {}),
      ...(capture.non_actionable_reason ? { non_actionable_reason: capture.non_actionable_reason } : {}),
      ...(frameId ? { frame_id: frameId } : {}),
    };

    const content = [{ type: "text", text: diffResult.text }];
    if (unchangedAfterMutation) {
      content.push({
        type: "text",
        text: "[effect_evidence unchanged] The window accessibility state did not change after the previous action.",
      });
    }
    if (capture.screenshot?.png_base64 && frameId) {
      content.push({
        type: "image",
        data: capture.screenshot.png_base64,
        mimeType: "image/png",
      });
      content.push({
        type: "text",
        text: JSON.stringify({
          image_ref: {
            frame_id: frameId,
            width: capture.screenshot.width,
            height: capture.screenshot.height,
          },
        }),
      });
    }

    const meta = buildAppAssociationMeta(capture.app);
    return {
      content,
      structuredContent,
      ...(meta ? { _meta: meta } : {}),
    };
  }

  function markSessionMutated(session) {
    if (session.latestScopeKey) {
      session.mutatedScopes.add(session.latestScopeKey);
    }
  }

  function wrapError(err) {
    if (err instanceof NativeDaemonError) {
      return errorResult(err.code, err.message, { actionSent: err.actionSent });
    }
    return errorResult("internal", err instanceof Error ? err.message : String(err));
  }

  return {
    get backend() {
      return daemon ? "mcode-native-rust-daemon" : "mcode-js-fallback";
    },

    async execute(input) {
      const toolName = String(input?.toolName ?? "");
      const args = (input?.arguments && typeof input.arguments === "object" ? input.arguments : {}) ?? {};
      const sessionId = input?.context?.sessionId ?? "default";
      const signal = input?.signal;
      const session = getSession(sessionId);

      try {
        switch (toolName) {
          case "request_access": {
            if (daemon) {
              const health = await daemon.call("request_access", {}, { signal });
              return jsonTextResult({
                ready: Boolean(health.ready),
                accessibility: health.accessibility ?? "unknown",
                screenRecording: health.screen_recording ?? "unknown",
                platform: health.platform ?? process.platform,
                backend: health.backend ?? "mcode-native-rust-daemon",
                capabilities: health.capabilities ?? [],
                ...(health.message ? { message: health.message } : {}),
              });
            }
            return jsonTextResult({
              ready: true,
              accessibility: "unknown",
              screenRecording: "unknown",
              platform: process.platform,
              backend: "mcode-js-fallback",
              capabilities: ["screenshot", "list_apps"],
            });
          }

          case "list_apps": {
            const apps = daemon
              ? await daemon.call("list_apps", {}, { signal })
              : await fallbackListApps();
            return jsonTextResult(apps);
          }

          case "list_windows": {
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            if (daemon) {
              const windows = await daemon.call(
                "list_windows",
                appRef ? { app_ref: appRef } : {},
                { signal },
              );
              return jsonTextResult(windows);
            }
            return jsonTextResult([]);
          }

          case "get_app_state": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            return await runCapture(args, session, signal);
          }

          case "left_click": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            if (!daemon) return errorResult("broker_unavailable", "Native mcode-cua-daemon binary is required for click actions.");
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            const resolved = resolveActionTarget(args.target, args, session, appRef);
            if (resolved.error) return errorResult(resolved.code ?? "element_unavailable", resolved.error);
            await daemon.call(
              "click",
              {
                session_id: session.sessionId,
                state_id: resolved.stateId,
                target: resolved.target,
                ...(appRef ? { app_ref: appRef } : {}),
                mouse_button: normalizeMouseButton(args.mouse_button ?? args.mouseButton ?? args.button),
                click_count: Math.max(1, Number(args.click_count ?? args.clickCount ?? 1)),
                modifiers: String(args.modifiers ?? ""),
                strategy: normalizeStrategy(args.strategy),
              },
              { signal },
            );
            markSessionMutated(session);
            if (args.return_state === "compact" || args.return_state === "full") {
              return await runCapture(
                { app_ref: appRef, disable_diffing: args.return_state === "full" },
                session,
                signal,
              );
            }
            return jsonTextResult({ ok: true, action_sent: true });
          }

          case "left_click_drag": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            if (!daemon) return errorResult("broker_unavailable", "Native mcode-cua-daemon binary is required for drag actions.");
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            const fromRes = resolveActionTarget(args.from_target ?? args.from, args, session, appRef);
            if (fromRes.error) return errorResult(fromRes.code ?? "element_unavailable", fromRes.error);
            const toRes = resolveActionTarget(args.to, args, session, appRef);
            if (toRes.error) return errorResult(toRes.code ?? "element_unavailable", toRes.error);
            await daemon.call(
              "drag",
              {
                session_id: session.sessionId,
                state_id: fromRes.stateId,
                from_target: fromRes.target,
                to: toRes.target,
                ...(appRef ? { app_ref: appRef } : {}),
                modifiers: String(args.modifiers ?? ""),
                strategy: normalizeStrategy(args.strategy),
              },
              { signal },
            );
            markSessionMutated(session);
            return jsonTextResult({ ok: true, action_sent: true });
          }

          case "scroll": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            if (!daemon) return errorResult("broker_unavailable", "Native mcode-cua-daemon binary is required for scroll actions.");
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            const resolved = resolveActionTarget(args.target, args, session, appRef);
            if (resolved.error) return errorResult(resolved.code ?? "element_unavailable", resolved.error);
            await daemon.call(
              "scroll",
              {
                session_id: session.sessionId,
                state_id: resolved.stateId,
                target: resolved.target,
                ...(appRef ? { app_ref: appRef } : {}),
                scroll_direction: normalizeDirection(args.scroll_direction ?? args.direction),
                scroll_amount: Math.min(100, Math.max(0.1, Number(args.scroll_amount ?? args.pages ?? 1))),
                strategy: normalizeStrategy(args.strategy),
              },
              { signal },
            );
            markSessionMutated(session);
            return jsonTextResult({ ok: true, action_sent: true });
          }

          case "set_value": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            if (!daemon) return errorResult("broker_unavailable", "Native mcode-cua-daemon binary is required for set_value.");
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            const resolved = resolveActionTarget(args.target, args, session, appRef);
            if (resolved.error) return errorResult(resolved.code ?? "element_unavailable", resolved.error);
            await daemon.call(
              "set_value",
              {
                session_id: session.sessionId,
                state_id: resolved.stateId,
                target: resolved.target,
                value: String(args.value ?? ""),
                ...(appRef ? { app_ref: appRef } : {}),
                strategy: normalizeStrategy(args.strategy),
              },
              { signal },
            );
            markSessionMutated(session);
            return jsonTextResult({ ok: true, action_sent: true });
          }

          case "select_text": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            if (!daemon) return errorResult("broker_unavailable", "Native mcode-cua-daemon binary is required for select_text.");
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            const resolved = resolveActionTarget(args.target, args, session, appRef);
            if (resolved.error) return errorResult(resolved.code ?? "element_unavailable", resolved.error);
            await daemon.call(
              "select_text",
              {
                session_id: session.sessionId,
                state_id: resolved.stateId,
                target: resolved.target,
                ...(Array.isArray(args.text_range) && args.text_range.length === 2
                  ? { text_range: [Math.max(0, Number(args.text_range[0])), Math.max(0, Number(args.text_range[1]))] }
                  : {}),
                ...(appRef ? { app_ref: appRef } : {}),
              },
              { signal },
            );
            markSessionMutated(session);
            return jsonTextResult({ ok: true, action_sent: true });
          }

          case "type": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            if (!daemon) return errorResult("broker_unavailable", "Native mcode-cua-daemon binary is required for type.");
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            const targetRes = args.target ? resolveActionTarget(args.target, args, session, appRef) : null;
            if (targetRes?.error) return errorResult(targetRes.code ?? "element_unavailable", targetRes.error);
            await daemon.call(
              "type_text",
              {
                session_id: session.sessionId,
                state_id: session.latestStateId,
                text: String(args.text ?? ""),
                ...(targetRes ? { target: targetRes.target } : {}),
                ...(appRef ? { app_ref: appRef } : {}),
                strategy: normalizeStrategy(args.strategy),
              },
              { signal },
            );
            markSessionMutated(session);
            return jsonTextResult({ ok: true, action_sent: true });
          }

          case "key": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            if (!daemon) return errorResult("broker_unavailable", "Native mcode-cua-daemon binary is required for key.");
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            const text = String(args.text ?? args.key ?? "").trim();
            if (!text) return errorResult("invalid_request", "key requires a key name or chord");
            await daemon.call(
              "key",
              {
                session_id: session.sessionId,
                text,
                repeat: Math.max(1, Math.min(50, Number(args.repeat ?? 1))),
                ...(typeof args.hold_seconds === "number" ? { hold_seconds: args.hold_seconds } : {}),
                ...(appRef ? { app_ref: appRef } : {}),
                strategy: normalizeStrategy(args.strategy),
              },
              { signal },
            );
            markSessionMutated(session);
            return jsonTextResult({ ok: true, action_sent: true });
          }

          case "paste": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            if (!daemon) return errorResult("broker_unavailable", "Native mcode-cua-daemon binary is required for paste.");
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            await daemon.call(
              "paste",
              {
                session_id: session.sessionId,
                text: String(args.text ?? ""),
                format: String(args.format ?? "text"),
                ...(appRef ? { app_ref: appRef } : {}),
              },
              { signal },
            );
            markSessionMutated(session);
            return jsonTextResult({ ok: true, action_sent: true });
          }

          case "perform_action": {
            const leaseErr = acquireLease(sessionId);
            if (leaseErr) return leaseErr;
            if (!daemon) return errorResult("broker_unavailable", "Native mcode-cua-daemon binary is required for perform_action.");
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            const resolved = resolveActionTarget(args.target, args, session, appRef);
            if (resolved.error) return errorResult(resolved.code ?? "element_unavailable", resolved.error);
            await daemon.call(
              "perform_action",
              {
                session_id: session.sessionId,
                state_id: resolved.stateId,
                target: resolved.target,
                action: String(args.action ?? "Press"),
                ...(appRef ? { app_ref: appRef } : {}),
              },
              { signal },
            );
            markSessionMutated(session);
            return jsonTextResult({ ok: true, action_sent: true });
          }

          case "stop_computer_control": {
            sessions.delete(sessionId);
            releaseLease(sessionId);
            if (daemon) {
              await daemon.call("release_session", { session_id: sessionId }, { signal }).catch(() => undefined);
            }
            return jsonTextResult({ ok: true, stopped: true });
          }

          default:
            return errorResult("method_not_found", `Unknown Computer Use tool: ${toolName}`);
        }
      } catch (err) {
        return wrapError(err);
      }
    },

    async closeSession(context) {
      const sid = context?.sessionId;
      if (!sid) return;
      sessions.delete(sid);
      releaseLease(sid);
      if (daemon) {
        await daemon.call("release_session", { session_id: sid }).catch(() => undefined);
      }
    },

    async dispose() {
      sessions.clear();
      activeLeaseOwner = null;
      if (daemon) {
        await daemon.dispose();
      }
    },
  };
}
