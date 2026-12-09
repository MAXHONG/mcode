import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_REQUEST_TIMEOUT_MS = 25_000;

export function getDaemonBinaryFileName(platform = process.platform) {
  return platform === "win32" ? "mcode-cua-daemon.exe" : "mcode-cua-daemon";
}

/**
 * 按确定优先级解析原生 Rust `mcode-cua-daemon` 可执行文件路径。
 * 找不到时返回 undefined，由上层平滑降级到纯 JS 回退实现。
 */
export function resolveNativeDaemonBinaryPath(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const binaryName = getDaemonBinaryFileName(platform);

  const explicit = env.MCODE_CUA_DAEMON_BIN?.trim();
  if (explicit && existsSync(explicit)) {
    return resolve(explicit);
  }

  const candidates = [];
  if (typeof process.resourcesPath === "string" && process.resourcesPath.trim()) {
    candidates.push(join(process.resourcesPath, "cua-daemon", binaryName));
  }
  candidates.push(
    join(MODULE_DIR, "bin", `${platform}-${arch}`, binaryName),
    join(MODULE_DIR, "native", "target", "release", binaryName),
    join(MODULE_DIR, "native", "target", "debug", binaryName),
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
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
  #buffer = "";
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
    this.#buffer = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      this.#buffer += chunk;
      let newlineIdx = this.#buffer.indexOf("\n");
      while (newlineIdx >= 0) {
        const line = this.#buffer.slice(0, newlineIdx).trim();
        this.#buffer = this.#buffer.slice(newlineIdx + 1);
        if (line) this.#handleLine(line);
        newlineIdx = this.#buffer.indexOf("\n");
      }
    });

    const failAll = (reason) => {
      if (this.#child === child) {
        this.#child = null;
      }
      for (const [, entry] of this.#pending) {
        clearTimeout(entry.timer);
        entry.reject(new NativeDaemonError("broker_unavailable", reason, false));
      }
      this.#pending.clear();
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
      entry.reject(
        new NativeDaemonError(
          typeof err.code === "string" ? err.code : "internal",
          typeof err.message === "string" ? err.message : "Native daemon call failed",
          err.action_sent === true,
        ),
      );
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
