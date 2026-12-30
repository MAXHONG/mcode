import type { WireErrorData } from "@mcode/shared/connector-protocol";
import { ConnectorError, type ConnectorErrorCode } from "../connectorError.js";
import { untilAborted } from "./abort.js";

export const MAX_LINE_BYTES = 8 * 1024 * 1024;

const METHOD_NOT_FOUND = -32601;
const INVALID_REQUEST = -32600;
const PARSE_ERROR = -32700;
const CONNECTOR_FAILED = -32000;

type RequestId = number | string;
type Fields = Record<string, unknown>;

export interface PeerHandlers {
  /** 返回值就是 result。signal 在对方取消或连接关闭时中止。 */
  onRequest(method: string, params: Fields, signal: AbortSignal): Promise<unknown>;
  onNotification(method: string, params: Fields): void;
  /** 对方发来的不是协议消息。 */
  onInvalid(reason: string): void;
}

export class MethodNotFound extends Error {}

/** 收到的错误回应。code 不一定是认识的错误码。 */
export class RemoteFailure extends ConnectorError {
  constructor(
    readonly rpcCode: number | null,
    data: Partial<WireErrorData>,
  ) {
    // 没有写明错误码的，说明对方自己出错了。
    const code = typeof data.code === "string" ? data.code : "internal";
    super(code as ConnectorErrorCode, data);
    this.name = "RemoteFailure";
  }
}

/** 一条连接上的 JSON-RPC：两个方向都能发请求，都能取消。连接器和 check 命令共用。 */
export class Peer {
  private nextId = 1;
  private readonly waiting = new Map<
    RequestId,
    { resolve(value: unknown): void; reject(error: unknown): void }
  >();
  private readonly running = new Map<RequestId, AbortController>();
  private closed: { reason: unknown } | null = null;

  constructor(
    private readonly write: (line: string) => void,
    private readonly handlers: PeerHandlers,
  ) {}

  async request<T>(method: string, params: object, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.closed) throw this.closed.reason;
    const id = this.nextId++;
    const answer = new Promise<unknown>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
    });
    this.send({ id, method, params });
    try {
      return (await (signal ? untilAborted(answer, signal) : answer)) as T;
    } catch (error) {
      if (signal?.aborted && this.waiting.has(id)) this.notify("$/cancel", { id });
      throw error;
    } finally {
      this.waiting.delete(id);
    }
  }

  notify(method: string, params: object): void {
    this.send({ method, params });
  }

  receive(line: string): void {
    const message = parseFields(line);
    if (!message || message.jsonrpc !== "2.0") {
      this.handlers.onInvalid("not a JSON-RPC 2.0 message");
      this.respondError(null, PARSE_ERROR, "invalid message", { code: "invalid-request" });
      return;
    }
    const id = isRequestId(message.id) ? message.id : null;
    if (typeof message.method !== "string") {
      this.settle(id, message);
      return;
    }
    const params = isFields(message.params) ? message.params : {};
    if (message.method === "$/cancel") {
      if (isRequestId(params.id)) this.running.get(params.id)?.abort(interrupted());
      return;
    }
    if (id === null) {
      this.handlers.onNotification(message.method, params);
      return;
    }
    void this.serve(id, message.method, params);
  }

  /** 退出之前让其他请求停下，它们会回应 interrupted；own 是退出这个请求自己的 signal。 */
  cancelOthers(own: AbortSignal): void {
    for (const controller of this.running.values())
      if (controller.signal !== own) controller.abort(interrupted());
  }

  /** 连接断了：等对方回应的和以后再发的全部失败，正在处理的全部停下。 */
  close(reason: unknown): void {
    this.closed = { reason };
    for (const { reject } of this.waiting.values()) reject(reason);
    this.waiting.clear();
    for (const controller of this.running.values()) controller.abort(reason);
  }

  private async serve(id: RequestId, method: string, params: Fields): Promise<void> {
    if (this.running.has(id)) {
      this.respondError(id, INVALID_REQUEST, "duplicate id", { code: "invalid-request" });
      return;
    }
    const controller = new AbortController();
    this.running.set(id, controller);
    const { signal } = controller;
    try {
      // 处理的一方可能不理会 signal；取消以后不等它，立即回应。
      const result = await untilAborted(this.handlers.onRequest(method, params, signal), signal);
      const line = JSON.stringify({ jsonrpc: "2.0", id, result: result ?? {} });
      if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new ConnectorError("document-too-large");
      this.write(line);
    } catch (error) {
      if (error instanceof MethodNotFound)
        this.respondError(id, METHOD_NOT_FOUND, "method not found", { code: "invalid-request" });
      else {
        const failure = error instanceof ConnectorError ? error : new ConnectorError("internal");
        this.respondError(id, CONNECTOR_FAILED, failure.code, failure.toWire());
      }
    } finally {
      this.running.delete(id);
    }
  }

  private settle(id: RequestId | null, message: Fields): void {
    const waiting = id === null ? undefined : this.waiting.get(id);
    // 已经取消的请求晚到的回应，正常丢掉。
    if (!waiting) return;
    if (isFields(message.error)) {
      const { code, data } = message.error;
      const fields = isFields(data) ? data : {};
      waiting.reject(new RemoteFailure(typeof code === "number" ? code : null, fields));
    } else waiting.resolve(message.result);
  }

  private respondError(
    id: RequestId | null,
    code: number,
    message: string,
    data: WireErrorData,
  ): void {
    this.send({ id, error: { code, message, data } });
  }

  private send(message: Fields): void {
    this.write(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }
}

export function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFields(line: string): Fields | null {
  try {
    const value: unknown = JSON.parse(line);
    return isFields(value) ? value : null;
  } catch {
    return null;
  }
}

function isRequestId(value: unknown): value is RequestId {
  return typeof value === "number" || typeof value === "string";
}

function interrupted(): ConnectorError {
  return new ConnectorError("interrupted");
}
