import { ConnectorError } from "@mcode/shared";
import { FeishuApiError } from "./apiErrors.js";
import { requestData, type ApiTarget, type HttpRequest } from "./apiRequest.js";
import type { Fields } from "./payload.js";

const RETRY_MS = 1_000;
/** 平台说同一条消息正在发送。 */
const SENDING = 230049;
/** 连接都没有建立，请求不可能到达平台。 */
const NEVER_CONNECTED: ReadonlySet<unknown> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/**
 * 把一条消息交给平台。确定没有发出时抛错；不知道有没有发出时返回 null。
 *
 * 结果不明时只用原来的请求再发一次：里面带着去重标识，平台保证一小时内同一个标识最多发出一条。
 * 第一次已经不明，第二次被拒绝也不能说明第一次没有发出去。
 */
export async function deliver(
  target: ApiTarget,
  request: HttpRequest,
  signal: AbortSignal,
  wait: (ms: number, signal: AbortSignal) => Promise<void>,
): Promise<Fields | null> {
  signal.throwIfAborted();
  try {
    return await requestOnce(target, request, signal);
  } catch (error) {
    if (!isDoubtful(error)) throw error;
  }
  try {
    await wait(RETRY_MS, signal);
    return await requestOnce(target, request, signal);
  } catch {
    return null;
  }
}

/** 只发一次。连接都没有建立时抛 NotSent，其余失败要由调用方判断平台有没有收到。 */
export async function requestOnce(
  target: ApiTarget,
  request: HttpRequest,
  signal: AbortSignal,
): Promise<Fields> {
  let unsent = false;
  const fetch: ApiTarget["fetch"] = async (...input) => {
    try {
      return await target.fetch(...input);
    } catch (error) {
      unsent = neverConnected(error);
      throw error;
    }
  };
  try {
    return await requestData({ ...target, fetch }, request, signal);
  } catch (error) {
    throw unsent && !signal.aborted ? new NotSent() : error;
  }
}

export class NotSent extends ConnectorError {
  constructor() {
    super("offline");
  }
}

/** 除了平台带着错误码明确拒绝，断线、超时、取消、网关故障和读不懂的返回都说不准。 */
function isDoubtful(error: unknown): boolean {
  if (error instanceof NotSent) return false;
  if (!(error instanceof FeishuApiError)) return true;
  if (error.code === "rate-limited") return false;
  return error.transient || error.platformCode === 0 || error.platformCode === SENDING;
}

/** 走代理时，连不上可能包在里层的原因里。 */
function neverConnected(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    const { code, syscall } = current as NodeJS.ErrnoException;
    if (NEVER_CONNECTED.has(code) || syscall === "connect") return true;
    current = current.cause;
  }
  return false;
}
