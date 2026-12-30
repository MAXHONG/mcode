import { once } from "node:events";
import type { Readable, Writable } from "node:stream";
import { ConnectorError } from "@mcode/shared";
import { createRequestPacer, type RequestPriority } from "#src/connectors/driverKit.js";
import { untilAborted } from "./abort.js";
import { connectorFailed } from "./faults.js";
import { PROTOCOL_LIMITS } from "./limits.js";
import { LineSplitter } from "./lineSplitter.js";
import { METHOD_NOT_FOUND, readWireError, toWireError } from "./wireErrors.js";

type Id = number | string;

export interface RpcRequestOptions {
  signal: AbortSignal;
  timeoutMs?: number;
  priority?: RequestPriority;
  /** 请求已经交给对方：之后没有等到结果，就不能说“没有做”。 */
  onWritten?(): void;
  /** 取消或超时之后结果才到，用来收拾它留下的东西。 */
  onLate?(result: unknown): void;
}

/** 不合格的一条被丢掉；broken 之后这个连接不能再用。 */
export type RpcFault = "bad-message" | "unknown-id" | "duplicate-id";
export type RpcBreakage = "line-too-long" | "not-reading";

export interface RpcHandlers {
  /** 返回 null 表示没有这个方法。 */
  request(method: string, params: unknown, signal: AbortSignal): Promise<unknown> | null;
  notification(method: string, params: unknown): void;
  onFault(fault: RpcFault): void;
  onBroken(breakage: RpcBreakage): void;
}

interface Pending {
  resolve(result: unknown): void;
  reject(error: unknown): void;
}

const MAX_CONCURRENT_CALLS = 8;
const MAX_CONCURRENT_REQUESTS = 16;
/** 对方一直不读标准输入，积压到这么多就不再等它。 */
const MAX_BACKLOG_BYTES = 2 * PROTOCOL_LIMITS.maxLineBytes;
/** 每秒处理的消息数。超过就先不读，让对方的输出堵住，不能占满我们的事件循环。 */
const MAX_MESSAGES_PER_SECOND = 2_000;
const MAX_ABANDONED = 1_000;
const MAX_ID_CHARS = 200;

/** 一条标准输入输出上的 JSON-RPC 2.0，一行一个 JSON。对方是别人写的程序，每一行都不可信。 */
export class RpcConnection {
  private readonly calls = createRequestPacer({ concurrency: MAX_CONCURRENT_CALLS, intervalMs: 0 });
  private readonly pending = new Map<Id, Pending>();
  /** 不再等结果的请求。它的结果晚到是正常的，不算对方出错。 */
  private readonly abandoned = new Map<Id, ((result: unknown) => void) | undefined>();
  private readonly incoming = new Map<Id, AbortController>();
  private readonly closed = new AbortController();
  private lastId = 0;
  private windowStartedAt = 0;
  private messagesInWindow = 0;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly handlers: RpcHandlers,
  ) {
    const lines = new LineSplitter(
      PROTOCOL_LIMITS.maxLineBytes,
      (line) => this.receive(line),
      () => this.handlers.onBroken("line-too-long"),
    );
    input.on("data", (chunk: Buffer) => {
      lines.push(chunk);
      this.throttle();
    });
    // 对方退出后写不进去、读不出来都会报错，由进程的退出事件统一处理。
    input.on("error", () => undefined);
    output.on("error", () => undefined);
  }

  /** 同时进行的有上限，多出来的排队。 */
  request(method: string, params: object, options: RpcRequestOptions): Promise<unknown> {
    return this.calls.run(options.priority ?? "background", options.signal, () =>
      this.send(method, params, options),
    );
  }

  /** 不排队：探活和请它退出不能被忙着的请求挡住。 */
  control(method: "ping" | "shutdown"): Promise<unknown> {
    return this.send(method, {}, { signal: this.closed.signal });
  }

  /** 所有等着的请求以 reason 失败，之后不再收发。 */
  close(reason: ConnectorError): void {
    if (this.closed.signal.aborted) return;
    this.closed.abort(reason);
    for (const { reject } of this.pending.values()) reject(reason);
    this.pending.clear();
    this.abandoned.clear();
    for (const controller of this.incoming.values()) controller.abort(reason);
  }

  private async send(method: string, params: object, options: RpcRequestOptions): Promise<unknown> {
    const { signal, timeoutMs, onWritten, onLate } = options;
    if (this.output.writableNeedDrain) await this.drained(signal);
    signal.throwIfAborted();
    this.closed.signal.throwIfAborted();
    const id = ++this.lastId;
    const answer = Promise.withResolvers<unknown>();
    const abandon = (reason: unknown) => {
      if (!this.pending.delete(id)) return;
      this.abandon(id, onLate);
      this.write({ method: "$/cancel", params: { id } });
      answer.reject(reason);
    };
    const cancel = () => abandon(signal.reason);
    const timer =
      timeoutMs === undefined
        ? null
        : setTimeout(() => abandon(new ConnectorError("platform-failed")), timeoutMs);
    this.pending.set(id, answer);
    signal.addEventListener("abort", cancel, { once: true });
    onWritten?.();
    this.write({ id, method, params });
    try {
      return await answer.promise;
    } finally {
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }

  private async drained(signal: AbortSignal): Promise<void> {
    const stop = AbortSignal.any([signal, this.closed.signal]);
    await once(this.output, "drain", { signal: stop }).catch((error: unknown) => {
      stop.throwIfAborted();
      throw error;
    });
  }

  private abandon(id: Id, onLate: ((result: unknown) => void) | undefined): void {
    if (this.abandoned.size >= MAX_ABANDONED) {
      const [oldest] = this.abandoned.keys();
      if (oldest !== undefined) this.abandoned.delete(oldest);
    }
    this.abandoned.set(id, onLate);
  }

  private write(message: object): void {
    if (this.closed.signal.aborted || !this.output.writable) return;
    this.output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    if (this.output.writableLength > MAX_BACKLOG_BYTES) this.handlers.onBroken("not-reading");
  }

  private throttle(): void {
    const now = performance.now();
    const elapsed = now - this.windowStartedAt;
    if (elapsed >= 1_000) {
      this.windowStartedAt = now;
      this.messagesInWindow = 0;
    } else if (this.messagesInWindow > MAX_MESSAGES_PER_SECOND) {
      this.input.pause();
      setTimeout(() => this.input.resume(), 1_000 - elapsed).unref();
    }
  }

  private receive(line: string): void {
    if (this.closed.signal.aborted) return;
    this.messagesInWindow++;
    const message = parseObject(line);
    if (message?.jsonrpc !== "2.0") return this.handlers.onFault("bad-message");
    const { id, method, params } = message;
    if (typeof method !== "string") return this.receiveAnswer(id, message);
    if (id === undefined) {
      if (method === "$/cancel") this.cancelIncoming(params);
      else this.handlers.notification(method, params);
      return;
    }
    if (!isId(id)) return this.handlers.onFault("bad-message");
    if (this.incoming.has(id)) return this.handlers.onFault("duplicate-id");
    void this.answer(id, method, params);
  }

  private receiveAnswer(id: unknown, message: Record<string, unknown>): void {
    if (!isId(id)) return this.handlers.onFault("bad-message");
    const pending = this.pending.get(id);
    if (!pending) {
      if (!this.abandoned.has(id)) return this.handlers.onFault("unknown-id");
      const onLate = this.abandoned.get(id);
      this.abandoned.delete(id);
      if ("result" in message) onLate?.(message.result);
      return;
    }
    this.pending.delete(id);
    if ("error" in message) {
      pending.reject(readWireError(message.error, Date.now()));
    } else if ("result" in message) {
      pending.resolve(message.result);
    } else {
      pending.reject(connectorFailed("invalid-output"));
      this.handlers.onFault("bad-message");
    }
  }

  private async answer(id: Id, method: string, params: unknown): Promise<void> {
    if (this.incoming.size >= MAX_CONCURRENT_REQUESTS)
      return this.write({ id, error: toWireError(new ConnectorError("busy")) });
    const controller = new AbortController();
    this.incoming.set(id, controller);
    try {
      const work = this.handlers.request(method, params, controller.signal);
      if (work) this.write({ id, result: await untilAborted(work, controller.signal) });
      else this.write({ id, error: { code: METHOD_NOT_FOUND, message: "method not found" } });
    } catch (error) {
      this.write({ id, error: toWireError(error) });
    } finally {
      this.incoming.delete(id);
    }
  }

  private cancelIncoming(params: unknown): void {
    const id = typeof params === "object" && params !== null && "id" in params ? params.id : null;
    if (isId(id)) this.incoming.get(id)?.abort(new ConnectorError("interrupted"));
  }
}

function isId(value: unknown): value is Id {
  return typeof value === "number" || (typeof value === "string" && value.length <= MAX_ID_CHARS);
}

function parseObject(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // 和不是对象一样处理。
  }
  return null;
}
