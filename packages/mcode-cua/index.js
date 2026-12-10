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
  resolveNativeDaemonBinary,
} from "./runtime/daemon-client.js";
import { CUA_APP_ASSOCIATIONS_META_KEY } from "./host-display-contract.js";
import { renderTreeOrDelta } from "./runtime/tree-diff.js";

const execFileAsync = promisify(execFile);
const CMD_TIMEOUT_MS = 15_000;
const MAX_AX_ELEMENTS = 450;
export const MCODE_CUA_LEASE_IDLE_MS_ENV = "MCODE_CUA_LEASE_IDLE_MS";
export const DEFAULT_CUA_LEASE_IDLE_MS = 120_000;
const MIN_CUA_LEASE_IDLE_MS = 5_000;
const MAX_CUA_LEASE_IDLE_MS = 3_600_000;

/** 解析租约空闲 TTL：非法/越界值回退默认，避免误配成 0 让任意会话随时抢占控制权。 */
export function resolveCuaLeaseIdleMs(env = process.env) {
  const raw = env?.[MCODE_CUA_LEASE_IDLE_MS_ENV];
  if (typeof raw !== "string" || !raw.trim()) return DEFAULT_CUA_LEASE_IDLE_MS;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < MIN_CUA_LEASE_IDLE_MS || parsed > MAX_CUA_LEASE_IDLE_MS) {
    return DEFAULT_CUA_LEASE_IDLE_MS;
  }
  return parsed;
}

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
  const daemonResolution =
    options.daemonClient !== undefined
      ? { path: options.daemonClient ? "injected" : undefined, tried: [], reason: options.daemonClient ? undefined : "native daemon disabled by caller" }
      : resolveNativeDaemonBinary({ env: options.env });
  const daemon =
    options.daemonClient !== undefined
      ? options.daemonClient
      : daemonResolution.path
        ? new NativeCuaDaemonClient(daemonResolution.path)
        : null;
  const daemonUnavailableReason = daemon ? undefined : daemonResolution.reason;
  const leaseIdleMs =
    typeof options.leaseIdleMs === "number" && options.leaseIdleMs > 0
      ? options.leaseIdleMs
      : resolveCuaLeaseIdleMs(options.env ?? process.env);
  const now = typeof options.now === "function" ? options.now : () => Date.now();

  /** @type {Map<string, any>} */
  const sessions = new Map();
  /**
   * 单会话控制权租约：{ owner, lastActivityAt }。
   * 修复原因：旧实现第一次 get_app_state 取得租约后只有 stop_computer_control / closeSession
   * 释放，而 node_repl 宿主从不调用 closeSession，导致一个会话用过 CUA 后其它会话永久
   * controller_busy。这里给租约加空闲 TTL，并在每次被接纳的调用开始/结束时刷新活跃时间。
   */
  let lease = null;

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

  async function releaseSessionState(sessionId, signal) {
    sessions.delete(sessionId);
    if (daemon) {
      await daemon
        .call("release_session", { session_id: sessionId }, signal ? { signal } : {})
        .catch(() => undefined);
    }
  }

  async function acquireLease(sessionId, signal) {
    if (lease && lease.owner !== sessionId) {
      const idleFor = now() - lease.lastActivityAt;
      if (lease.inFlight > 0 || idleFor < leaseIdleMs) {
        return errorResult(
          "controller_busy",
          `Another Mcode Computer Use session owns control: ${lease.owner} (idle ${Math.max(0, Math.round(idleFor / 1000))}s; released after ${Math.round(leaseIdleMs / 1000)}s idle)`,
        );
      }
      // 空闲超时接管：旧会话的冻结快照与 daemon 句柄一并释放，旧 state_id 之后会返回
      // element_unavailable，不会误操作到新会话的窗口。
      const previous = lease.owner;
      lease = null;
      await releaseSessionState(previous, signal);
    }
    if (!lease) lease = { owner: sessionId, lastActivityAt: now(), inFlight: 0 };
    lease.lastActivityAt = now();
    return undefined;
  }

  function touchLease(sessionId) {
    if (lease && lease.owner === sessionId) lease.lastActivityAt = now();
  }

  function releaseLease(sessionId) {
    if (lease && lease.owner === sessionId) {
      lease = null;
    }
  }

  /** 在租约保护下执行一次调用：执行中不计空闲，开始与结束都刷新活跃时间。 */
  async function withLease(sessionId, signal, run) {
    const leaseErr = await acquireLease(sessionId, signal);
    if (leaseErr) return leaseErr;
    const held = lease;
    held.inFlight += 1;
    try {
      return await run();
    } finally {
      held.inFlight = Math.max(0, held.inFlight - 1);
      touchLease(sessionId);
    }
  }

  function daemonRequiredError(action) {
    return errorResult(
      "broker_unavailable",
      `Native mcode-cua-daemon binary is required for ${action}.${daemonUnavailableReason ? ` ${daemonUnavailableReason}` : ""}`,
    );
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

  function fallbackAccessResult() {
    // 修复原因：旧回退返回 ready:true，但除 list_apps/截图外所有动作都报 broker_unavailable，
    // 模型据此反复重试动作。没有原生 daemon 时如实报告不可用及原因（尝试过的路径）。
    return jsonTextResult({
      ready: false,
      accessibility: "unknown",
      screenRecording: "unknown",
      platform: process.platform,
      backend: "mcode-js-fallback",
      capabilities: ["list_apps", "screenshot"],
      message:
        "Native mcode-cua-daemon is unavailable; only list_apps and full-screen screenshots work. Element actions, typing and keys are disabled.",
      ...(daemonUnavailableReason ? { daemon_unavailable_reason: daemonUnavailableReason } : {}),
    });
  }

  /** 需要原生 daemon 的动作统一入口：校验 daemon、目标解析失败 fail-closed、成功后标记变更。 */
  async function runAction(session, signal, actionName, build) {
    if (!daemon) return daemonRequiredError(actionName);
    const prepared = build();
    if (prepared.error) return prepared.error;
    await daemon.call(prepared.method, prepared.params, { signal });
    markSessionMutated(session);
    return prepared.after ? await prepared.after() : jsonTextResult({ ok: true, action_sent: true });
  }

  function targetError(resolved) {
    return errorResult(resolved.code ?? "element_unavailable", resolved.error);
  }

  async function dispatchLeased(toolName, args, session, signal) {
    switch (toolName) {
      case "get_app_state":
        return await runCapture(args, session, signal);

      case "left_click":
        return await runAction(session, signal, "click actions", () => {
          const appRef = normalizeAppRef(args.app_ref ?? args.app);
          const resolved = resolveActionTarget(args.target, args, session, appRef);
          if (resolved.error) return { error: targetError(resolved) };
          return {
            method: "click",
            params: {
              session_id: session.sessionId,
              state_id: resolved.stateId,
              target: resolved.target,
              ...(appRef ? { app_ref: appRef } : {}),
              mouse_button: normalizeMouseButton(args.mouse_button ?? args.mouseButton ?? args.button),
              click_count: Math.max(1, Number(args.click_count ?? args.clickCount ?? 1)),
              modifiers: String(args.modifiers ?? ""),
              strategy: normalizeStrategy(args.strategy),
            },
            after:
              args.return_state === "compact" || args.return_state === "full"
                ? () =>
                    runCapture(
                      { app_ref: appRef, disable_diffing: args.return_state === "full" },
                      session,
                      signal,
                    )
                : undefined,
          };
        });

      case "left_click_drag":
        return await runAction(session, signal, "drag actions", () => {
          const appRef = normalizeAppRef(args.app_ref ?? args.app);
          const fromRes = resolveActionTarget(args.from_target ?? args.from, args, session, appRef);
          if (fromRes.error) return { error: targetError(fromRes) };
          const toRes = resolveActionTarget(args.to, args, session, appRef);
          if (toRes.error) return { error: targetError(toRes) };
          return {
            method: "drag",
            params: {
              session_id: session.sessionId,
              state_id: fromRes.stateId,
              from_target: fromRes.target,
              to: toRes.target,
              ...(appRef ? { app_ref: appRef } : {}),
              modifiers: String(args.modifiers ?? ""),
              strategy: normalizeStrategy(args.strategy),
            },
          };
        });

      case "scroll":
        return await runAction(session, signal, "scroll actions", () => {
          const appRef = normalizeAppRef(args.app_ref ?? args.app);
          const resolved = resolveActionTarget(args.target, args, session, appRef);
          if (resolved.error) return { error: targetError(resolved) };
          return {
            method: "scroll",
            params: {
              session_id: session.sessionId,
              state_id: resolved.stateId,
              target: resolved.target,
              ...(appRef ? { app_ref: appRef } : {}),
              scroll_direction: normalizeDirection(args.scroll_direction ?? args.direction),
              scroll_amount: Math.min(100, Math.max(0.1, Number(args.scroll_amount ?? args.pages ?? 1))),
              strategy: normalizeStrategy(args.strategy),
            },
          };
        });

      case "set_value":
        return await runAction(session, signal, "set_value", () => {
          const appRef = normalizeAppRef(args.app_ref ?? args.app);
          const resolved = resolveActionTarget(args.target, args, session, appRef);
          if (resolved.error) return { error: targetError(resolved) };
          return {
            method: "set_value",
            params: {
              session_id: session.sessionId,
              state_id: resolved.stateId,
              target: resolved.target,
              value: String(args.value ?? ""),
              ...(appRef ? { app_ref: appRef } : {}),
              strategy: normalizeStrategy(args.strategy),
            },
          };
        });

      case "select_text":
        return await runAction(session, signal, "select_text", () => {
          const appRef = normalizeAppRef(args.app_ref ?? args.app);
          const resolved = resolveActionTarget(args.target, args, session, appRef);
          if (resolved.error) return { error: targetError(resolved) };
          return {
            method: "select_text",
            params: {
              session_id: session.sessionId,
              state_id: resolved.stateId,
              target: resolved.target,
              ...(Array.isArray(args.text_range) && args.text_range.length === 2
                ? {
                    text_range: [
                      Math.max(0, Number(args.text_range[0])),
                      Math.max(0, Number(args.text_range[1])),
                    ],
                  }
                : {}),
              ...(appRef ? { app_ref: appRef } : {}),
            },
          };
        });

      case "type":
        return await runAction(session, signal, "type", () => {
          const appRef = normalizeAppRef(args.app_ref ?? args.app);
          const targetRes = args.target ? resolveActionTarget(args.target, args, session, appRef) : null;
          if (targetRes?.error) return { error: targetError(targetRes) };
          return {
            method: "type_text",
            params: {
              session_id: session.sessionId,
              // 修复原因：旧实现固定用 session.latestStateId（会话最近一次观察，可能属于另一个 App），
              // 同一会话交替操作两个 App 时 type 的元素索引会落到错误快照。统一按 app_ref 查找。
              state_id: targetRes?.stateId ?? lookupStateIdForApp(session, appRef),
              text: String(args.text ?? ""),
              ...(targetRes ? { target: targetRes.target } : {}),
              ...(appRef ? { app_ref: appRef } : {}),
              strategy: normalizeStrategy(args.strategy),
            },
          };
        });

      case "key":
        return await runAction(session, signal, "key", () => {
          const appRef = normalizeAppRef(args.app_ref ?? args.app);
          const text = String(args.text ?? args.key ?? "").trim();
          if (!text) return { error: errorResult("invalid_request", "key requires a key name or chord") };
          return {
            method: "key",
            params: {
              session_id: session.sessionId,
              text,
              repeat: Math.max(1, Math.min(50, Number(args.repeat ?? 1))),
              ...(typeof args.hold_seconds === "number" ? { hold_seconds: args.hold_seconds } : {}),
              ...(appRef ? { app_ref: appRef } : {}),
              strategy: normalizeStrategy(args.strategy),
            },
          };
        });

      case "paste":
        return await runAction(session, signal, "paste", () => {
          const appRef = normalizeAppRef(args.app_ref ?? args.app);
          return {
            method: "paste",
            params: {
              session_id: session.sessionId,
              text: String(args.text ?? ""),
              format: String(args.format ?? "text"),
              ...(appRef ? { app_ref: appRef } : {}),
            },
          };
        });

      case "perform_action":
        return await runAction(session, signal, "perform_action", () => {
          const appRef = normalizeAppRef(args.app_ref ?? args.app);
          const resolved = resolveActionTarget(args.target, args, session, appRef);
          if (resolved.error) return { error: targetError(resolved) };
          return {
            method: "perform_action",
            params: {
              session_id: session.sessionId,
              state_id: resolved.stateId,
              target: resolved.target,
              action: String(args.action ?? "Press"),
              ...(appRef ? { app_ref: appRef } : {}),
            },
          };
        });

      default:
        return errorResult("method_not_found", `Unknown Computer Use tool: ${toolName}`);
    }
  }

  const LEASED_TOOLS = new Set([
    "get_app_state",
    "left_click",
    "left_click_drag",
    "scroll",
    "set_value",
    "select_text",
    "type",
    "key",
    "paste",
    "perform_action",
  ]);

  return {
    get backend() {
      return daemon ? "mcode-native-rust-daemon" : "mcode-js-fallback";
    },

    /** 没有原生 daemon 时的原因（尝试过的路径）；有 daemon 时为 undefined。 */
    get daemonUnavailableReason() {
      return daemonUnavailableReason;
    },

    /** 只读健康查询（不弹系统授权框），供设置页权限状态使用；无 daemon 时返回 undefined。 */
    async queryHealth(queryOptions = {}) {
      if (!daemon) return undefined;
      return await daemon.call("health", {}, queryOptions.signal ? { signal: queryOptions.signal } : {});
    },

    /** 回收 daemon 子进程，让下一次调用由新进程重新判定系统授权（macOS AX 进程级缓存）。 */
    async resetNativeDaemon() {
      if (daemon && typeof daemon.reset === "function") await daemon.reset();
    },

    async execute(input) {
      const toolName = String(input?.toolName ?? "");
      const args = (input?.arguments && typeof input.arguments === "object" ? input.arguments : {}) ?? {};
      const sessionId = input?.context?.sessionId ?? "default";
      const signal = input?.signal;

      try {
        if (LEASED_TOOLS.has(toolName)) {
          return await withLease(sessionId, signal, () =>
            dispatchLeased(toolName, args, getSession(sessionId), signal),
          );
        }
        switch (toolName) {
          case "request_access": {
            if (!daemon) return fallbackAccessResult();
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

          case "list_apps": {
            const apps = daemon ? await daemon.call("list_apps", {}, { signal }) : await fallbackListApps();
            return jsonTextResult(apps);
          }

          case "list_windows": {
            const appRef = normalizeAppRef(args.app_ref ?? args.app);
            if (daemon) {
              const windows = await daemon.call("list_windows", appRef ? { app_ref: appRef } : {}, { signal });
              return jsonTextResult(windows);
            }
            return jsonTextResult([]);
          }

          case "stop_computer_control": {
            releaseLease(sessionId);
            await releaseSessionState(sessionId, signal);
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
      releaseLease(sid);
      await releaseSessionState(sid);
    },

    async dispose() {
      sessions.clear();
      lease = null;
      if (daemon) {
        await daemon.dispose();
      }
    },
  };
}
