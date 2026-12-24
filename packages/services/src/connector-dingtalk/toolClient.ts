import { AsyncLocalStorage } from "node:async_hooks";
import {
  Client,
  InsufficientScopeError,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import { type RequestPacer, type RequestPriority, untilAborted } from "../connectors/driverKit.js";
import { createBoundedFetch, singleReply } from "./boundedFetch.js";
import { classifyFailure, ToolFailure } from "./failures.js";
import { isObject, type JsonObject } from "./shape.js";
import { readToolResult } from "./toolResult.js";
import { type DingtalkService, isAllowedWrite, isReadOnlyTool, serviceUrl } from "./tools.js";

/** 只是兜底：单次请求的时限在 boundedFetch 里，这里要容得下换令牌。 */
const SDK_TIMEOUT_MS = 120_000;

/** 工具结果的外形各服务不统一，由 toolResult.ts 检查，不用 SDK 自带的格式。 */
const anyResult = z.looseObject({});
const toolList = z.object({
  tools: z.array(z.object({ name: z.string() })),
  nextCursor: z.string().optional(),
});

export interface CallOptions {
  priority: RequestPriority;
  signal: AbortSignal;
}

export interface WriteCallOptions extends CallOptions {
  /** 排完队、马上要发出时调用，抛错就不发。它返回之后不再等任何事。 */
  beforeSend(): Promise<void>;
}

/** 正在发请求的是哪次调用。取消要真的断开请求，SDK 默认只停止等待，还会再发一条“已取消”。 */
const currentCall = new AsyncLocalStorage<CallOptions & Partial<WriteCallOptions>>();

export interface ToolClientOptions {
  mcpOrigin: string;
  service: DingtalkService;
  appVersion: string;
  fetch: typeof fetch;
  /** 按 HTTP 请求限速：第一次调用前还要握手两次，按调用限速会超出。 */
  pacer: RequestPacer;
  /** 每次请求前取令牌。遇到 401 由调用方换令牌再试，不让 SDK 自己走授权，否则会绕过刷新锁。 */
  token(): Promise<string>;
}

/** 一个钉钉 MCP 服务的连接。只负责协议：连接、会话过期重连一次、把错误换成稳定的错误码。 */
export class ToolClient {
  private readonly closed = new AbortController();
  private connection: Promise<Client> | null = null;

  constructor(private readonly options: ToolClientOptions) {}

  /** 只读工具都从这里发出，名单之外的名字在发出之前就拦下。 */
  async callTool(name: string, args: JsonObject, call: CallOptions): Promise<unknown> {
    if (!isReadOnlyTool(this.options.service, name)) throw new ConnectorError("internal");
    return this.run(call, (client) => callTool(client, name, args));
  }

  /** 写请求只从这里发出，最多一次：会话过期、断线都不重发。 */
  async writeTool(name: string, args: JsonObject, call: WriteCallOptions): Promise<unknown> {
    if (!isAllowedWrite(this.options.service, name, args)) throw new ConnectorError("internal");
    return this.run(call, (client) => callTool(client, name, args), { resendable: false });
  }

  async listToolNames(call: CallOptions): Promise<Set<string>> {
    const names = new Set<string>();
    let cursor: string | undefined;
    do {
      const params = cursor ? { cursor } : {};
      const page = await this.run(call, (client) =>
        client.request({ method: "tools/list", params }, toolList, { timeout: SDK_TIMEOUT_MS }),
      );
      const before = names.size;
      for (const tool of page.tools) names.add(tool.name);
      cursor = names.size > before ? page.nextCursor : undefined;
    } while (cursor);
    return names;
  }

  async close(): Promise<void> {
    this.closed.abort(new ConnectorError("interrupted"));
    const client = await this.connection?.catch(() => null);
    this.connection = null;
    await client?.close();
  }

  private run<T>(
    call: CallOptions,
    request: (client: Client) => Promise<T>,
    { resendable } = { resendable: true },
  ): Promise<T> {
    return currentCall.run(call, async () => {
      // 等连接、等换令牌的时候也能马上取消；换令牌本身在后台做完，新令牌不会丢。
      const attempt = async (connection: Promise<Client>) =>
        untilAborted(
          connection.then((client) => request(client)),
          call.signal,
        );
      const connection = this.connect(call.priority);
      try {
        try {
          return await attempt(connection);
        } catch (error) {
          // 会话过期时 SDK 不会自己重连；只读的可以放心重发，写请求只换掉连接，留给下一次用。
          if (!(error instanceof SdkHttpError) || error.status !== 404) throw error;
          if (this.connection === connection) this.connection = null;
          if (!resendable) throw error;
          return await attempt(this.connect(call.priority));
        }
      } catch (error) {
        if (call.signal.aborted) throw call.signal.reason;
        throw toFailure(error);
      }
    });
  }

  /** 几次调用共用一个连接，所以不随其中某一次取消。 */
  private connect(priority: RequestPriority): Promise<Client> {
    if (this.connection) return this.connection;
    const { signal } = this.closed;
    const connection = currentCall.run({ priority, signal }, () => this.open());
    this.connection = connection;
    connection.catch(() => {
      if (this.connection === connection) this.connection = null;
    });
    return connection;
  }

  private async open(): Promise<Client> {
    const { mcpOrigin, service, appVersion, pacer, token } = this.options;
    const { signal: closed } = this.closed;
    const send = createBoundedFetch(
      singleReply(this.options.fetch),
      () => currentCall.getStore()?.signal ?? closed,
    );
    const client = new Client({ name: "mcode", version: appVersion });
    let connected = false;
    const transport = new StreamableHTTPClientTransport(new URL(serviceUrl(mcpOrigin, service)), {
      authProvider: { token },
      onInsufficientScope: "throw",
      fetch: async (input, init) => {
        // 平台不支持推送；SDK 握手后总会试着订阅，直接回答“不支持”，省一次请求。
        if (init?.method === "GET") return new Response(null, { status: 405 });
        const call = currentCall.getStore() ?? { priority: "background", signal: closed };
        const response = await pacer.run(call.priority, call.signal, async () => {
          await call.beforeSend?.();
          return send(input, init);
        });
        return connected ? response : rejectRefusal(response);
      },
    });
    await client.connect(transport, { timeout: SDK_TIMEOUT_MS });
    connected = true;
    return client;
  }
}

function callTool(client: Client, name: string, args: JsonObject): Promise<unknown> {
  return client.request({ method: "tools/call", params: { name, arguments: args } }, anyResult, {
    timeout: SDK_TIMEOUT_MS,
  });
}

/**
 * 令牌被拒绝或管理员关了这种连接时，握手得到的可能是工具失败的那种外形。SDK 只会说格式不对，
 * 这里先认出来，用户才知道该重新登录还是找管理员。
 */
async function rejectRefusal(response: Response): Promise<Response> {
  const text = await response.text();
  const { status, headers } = response;
  if (text) {
    try {
      const { result } = JSON.parse(text) as { result?: unknown };
      if (isObject(result) && Array.isArray(result.content)) readToolResult(result, false);
    } catch (error) {
      if (error instanceof ToolFailure) throw error;
      // 不是 JSON 的交给 SDK 判断。
    }
  }
  return new Response(text || null, { status, headers });
}

/** SDK 的错误信息里有响应原文，只取状态码和错误码。 */
function toFailure(error: unknown): ToolFailure {
  if (error instanceof ToolFailure) return error;
  if (error instanceof ConnectorError) {
    const kind = error.code === "offline" ? "transient" : "final";
    return new ToolFailure(error.code, kind, { traceId: error.traceId, detail: error.detail });
  }
  if (error instanceof UnauthorizedError) return new ToolFailure("signed-out", "unauthorized");
  if (error instanceof InsufficientScopeError) return new ToolFailure("blocked-by-admin", "final");
  if (error instanceof ProtocolError) {
    const failure = { code: "", message: error.message, retryable: error.code === -32603 };
    const classified = classifyFailure(failure, false);
    return classified.code === "platform-failed" && classified.kind === "final"
      ? new ToolFailure("platform-changed", "final")
      : classified;
  }
  if (error instanceof SdkHttpError) {
    if (error.status === 401) return new ToolFailure("signed-out", "unauthorized");
    if (error.status === 403) return new ToolFailure("blocked-by-admin", "final");
    return new ToolFailure("platform-changed", "final");
  }
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
    return new ToolFailure("offline", "transient");
  }
  // 维护页会以 200 和网页内容返回，过一会儿就恢复。
  if (error instanceof SdkError && error.code === SdkErrorCode.ClientHttpUnexpectedContent) {
    return new ToolFailure("platform-failed", "transient");
  }
  return new ToolFailure("platform-changed", "final");
}
