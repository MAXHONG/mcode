import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_FILE_DIR = dirname(fileURLToPath(import.meta.url));
const MODULE_DIR = resolve(MODULE_FILE_DIR, "..");
const DEFAULT_REQUEST_TIMEOUT_MS = 25_000;
const MAX_ANCESTOR_SEARCH_DEPTH = 12;
export const MCODE_CUA_DAEMON_BIN_ENV = "MCODE_CUA_DAEMON_BIN";

export function getDaemonBinaryFileName(platform = process.platform) {
  return platform === "win32" ? "mcode-cua-daemon.exe" : "mcode-cua-daemon";
}

function isUsableExecutable(candidate, platform) {
  try {
    if (!statSync(candidate).isFile()) return false;
    // Windows 没有可执行位；其余平台必须可执行，避免把只读拷贝/损坏产物当成 daemon 后启动失败。
    if (platform !== "win32") accessSync(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 从起点向上查找 monorepo 内的 `packages/mcode-cua` 包根。
 * 修复原因：桌面 Host / node_repl 都把本包 bundle 进各自产物，bundle 后 import.meta.url
 * 指向 `packages/desktop/out/host` 或 `node-repl-host/dist/mcp`，旧实现只看 MODULE_DIR，
 * 开发态永远找不到 daemon、静默降级成 JS 回退。只从「代码自身位置」向上找，绝不从
 * process.cwd()（= 用户 workspace，内容不可信）找，否则打开恶意仓库即可让 CUA 执行伪造的 daemon。
 */
function findAncestorPackageRoots(start) {
  const roots = [];
  if (typeof start !== "string" || !start.trim()) return roots;
  let current = resolve(start);
  for (let depth = 0; depth < MAX_ANCESTOR_SEARCH_DEPTH; depth += 1) {
    const candidate = join(current, "packages", "mcode-cua");
    if (existsSync(join(candidate, "package.json"))) roots.push(candidate);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return roots;
}

/**
 * 列出 daemon 的全部候选路径（按优先级）。导出给诊断与测试使用；
 * `MCODE_CUA_DAEMON_BIN` 不在列表中，由 resolveNativeDaemonBinary 单独处理。
 */
export function listNativeDaemonCandidates(options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const binaryName = getDaemonBinaryFileName(platform);
  const resourcesPath =
    "resourcesPath" in options ? options.resourcesPath : process.resourcesPath;
  const moduleDir = options.moduleDir ?? MODULE_DIR;
  const moduleFileDir = options.moduleFileDir ?? MODULE_FILE_DIR;
  const entryPath = "entryPath" in options ? options.entryPath : process.argv[1];

  const packageRoots = [moduleDir];
  for (const start of [moduleFileDir, entryPath ? dirname(entryPath) : undefined]) {
    for (const root of findAncestorPackageRoots(start)) {
      if (!packageRoots.includes(root)) packageRoots.push(root);
    }
  }

  const candidates = [];
  if (typeof resourcesPath === "string" && resourcesPath.trim()) {
    candidates.push(join(resourcesPath, "cua-daemon", binaryName));
  }
  for (const root of packageRoots) {
    candidates.push(
      join(root, "bin", `${platform}-${arch}`, binaryName),
      join(root, "native", "target", "release", binaryName),
      join(root, "native", "target", "debug", binaryName),
    );
  }
  return [...new Set(candidates)];
}

/**
 * 解析 daemon 并返回诊断信息：`{ path?, tried, reason? }`。
 * 找不到时 reason 说明尝试过的位置，供 request_access / 动作错误如实告知，而不是假装 ready。
 */
export function resolveNativeDaemonBinary(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const tried = [];

  const explicit = env[MCODE_CUA_DAEMON_BIN_ENV]?.trim();
  if (explicit) {
    const explicitPath = resolve(explicit);
    tried.push(explicitPath);
    if (isUsableExecutable(explicitPath, platform)) return { path: explicitPath, tried };
  }

  for (const candidate of listNativeDaemonCandidates(options)) {
    tried.push(candidate);
    if (isUsableExecutable(candidate, platform)) return { path: candidate, tried };
  }
  return {
    tried,
    reason: `mcode-cua-daemon binary was not found (tried: ${tried.join(", ")})`,
  };
}

/**
 * 按确定优先级解析原生 Rust `mcode-cua-daemon` 可执行文件路径。
 * 找不到时返回 undefined，由上层降级到纯 JS 回退实现（并如实报告不可用原因）。
 */
export function resolveNativeDaemonBinaryPath(options = {}) {
  return resolveNativeDaemonBinary(options).path;
}

export class NativeDaemonError extends Error {
  constructor(code, message, actionSent = false) {
    super(message);
    this.name = "NativeDaemonError";
    this.code = code || "internal";
    this.actionSent = actionSent === true;
  }
}

/**
 * 常驻 Rust `mcode-cua-daemon` NDJSON 客户端：
 * - 单进程懒启动并常驻保活，消除子进程冷启动延迟
 * - 内部串行队列防并发输入交错，支持超时与 AbortSignal 取消
 * - 子进程异常退出时自动清理并在下次调用自动拉起
 */
export class NativeCuaDaemonClient {
  #binaryPath;
  #child = null;
  #pending = new Map();
  #queue = Promise.resolve();
  #disposed = false;

  constructor(binaryPath) {
    this.#binaryPath = binaryPath;
  }

  get binaryPath() {
    return this.#binaryPath;
  }

  #ensureStarted() {
    if (this.#disposed) {
      throw new NativeDaemonError("broker_unavailable", "Native CUA daemon client has been disposed");
    }
    if (this.#child && !this.#child.killed && this.#child.exitCode === null) {
      return this.#child;
    }
    const child = spawn(this.#binaryPath, ["--stdio"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.#child = child;
    // 缓冲按子进程隔离：reset 后旧进程迟到的 stdout 不能拼进新进程的协议流。
    let buffer = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx >= 0) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (line) this.#handleLine(line);
        newlineIdx = buffer.indexOf("\n");
      }
    });
    // stderr 只承载诊断日志；必须持续消费，否则 daemon 写满管道缓冲后会阻塞在 eprintln。
    child.stderr?.resume();

    const failAll = (reason) => {
      if (this.#child === child) {
        this.#child = null;
      }
      // 只拒绝属于这个子进程的请求：reset 后旧进程的 exit 事件不能误杀新进程上的在途请求。
      for (const [id, entry] of this.#pending) {
        if (entry.child !== child) continue;
        clearTimeout(entry.timer);
        entry.reject(new NativeDaemonError("broker_unavailable", reason, false));
        this.#pending.delete(id);
      }
    };

    child.once("error", (err) => {
      failAll(`mcode-cua-daemon spawn error: ${err.message}`);
    });
    child.once("exit", (code, signal) => {
      failAll(`mcode-cua-daemon exited unexpectedly (code=${code}, signal=${signal})`);
    });
    return child;
  }

  #handleLine(line) {
    let payload;
    try {
      payload = JSON.parse(line);
    } catch {
      return;
    }
    const id = typeof payload?.id === "string" ? payload.id : "";
    const entry = this.#pending.get(id);
    if (!entry) return;
    this.#pending.delete(id);
    clearTimeout(entry.timer);
    if (payload.ok === true) {
      entry.resolve(payload.result);
    } else {
      const err = payload.error ?? {};
      // 修复原因：macOS AXIsProcessTrusted 结果有进程级缓存，用户在系统设置授权后常驻 daemon
      // 仍会一直报 permission_denied，只能重启 Mcode。收到该错误后回收子进程，下一次调用由
      // 新进程重新判定授权（与 Helper 授权后重启的既有语义一致）。
      if (err.code === "permission_denied") this.#scheduleReset();
      entry.reject(
        new NativeDaemonError(
          typeof err.code === "string" ? err.code : "internal",
          typeof err.message === "string" ? err.message : "Native daemon call failed",
          err.action_sent === true,
        ),
      );
    }
  }

  #scheduleReset() {
    const child = this.#child;
    if (!child) return;
    this.#child = null;
    // 当前响应已在处理中；让子进程在本轮事件循环之后退出，不影响已解析的 Promise。
    setImmediate(() => {
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      if (!child.killed) child.kill();
    });
  }

  /**
   * 回收当前 daemon 子进程（不 dispose 客户端）；下一次 call 懒启动新进程。
   * 供设置页「重新检测权限」使用：macOS 授权需要新进程才能生效。
   */
  async reset() {
    const child = this.#child;
    this.#child = null;
    if (child && !child.killed) {
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      child.kill();
    }
  }

  async call(method, params = {}, options = {}) {
    const run = () => this.#sendOnce(method, params, options);
    const next = this.#queue.then(run, run);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async #sendOnce(method, params, options) {
    const signal = options.signal;
    if (signal?.aborted) {
      throw new NativeDaemonError("timeout", "Computer Use request was aborted");
    }
    const child = this.#ensureStarted();
    const id = randomUUID();
    const timeoutMs = Number(options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);

    return await new Promise((resolvePromise, rejectPromise) => {
      const onAbort = () => {
        this.#pending.delete(id);
        clearTimeout(timer);
        rejectPromise(new NativeDaemonError("timeout", "Computer Use request aborted", false));
      };
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        signal?.removeEventListener("abort", onAbort);
        // 单次系统调用卡死超时时主动重置子进程，防止后续串行队列连环阻塞
        if (this.#child === child && !child.killed) {
          this.#child = null;
          try {
            child.kill();
          } catch {
            // ignore
          }
        }
        rejectPromise(
          new NativeDaemonError(
            "timeout",
            `Native CUA daemon timed out on '${method}' after ${timeoutMs}ms`,
            false,
          ),
        );
      }, timeoutMs);

      signal?.addEventListener("abort", onAbort, { once: true });

      this.#pending.set(id, {
        child,
        timer,
        resolve: (val) => {
          signal?.removeEventListener("abort", onAbort);
          resolvePromise(val);
        },
        reject: (err) => {
          signal?.removeEventListener("abort", onAbort);
          rejectPromise(err);
        },
      });

      try {
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      } catch (err) {
        this.#pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        rejectPromise(
          new NativeDaemonError(
            "broker_unavailable",
            `Failed to write request to native daemon: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }
    });
  }

  async dispose() {
    this.#disposed = true;
    const child = this.#child;
    this.#child = null;
    for (const [, entry] of this.#pending) {
      clearTimeout(entry.timer);
      entry.reject(new NativeDaemonError("broker_unavailable", "Native daemon disposed"));
    }
    this.#pending.clear();
    if (child && !child.killed) {
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      child.kill();
    }
  }
}
