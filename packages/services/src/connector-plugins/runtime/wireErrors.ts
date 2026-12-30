import { ConnectorError, type ConnectorIssueCode, type ConnectorSendRefusal } from "@mcode/shared";
import { z } from "zod";
import { connectorFailed } from "./faults.js";

/** 连接器可以报告的错误码。写成完整的表，以后加了新错误码，这里会编译不过。 */
const ACCEPTED: Record<ConnectorIssueCode, boolean> = {
  "signed-out": true,
  offline: true,
  "rate-limited": true,
  "quota-exceeded": true,
  "permission-missing": true,
  "blocked-by-admin": true,
  "platform-changed": true,
  "platform-failed": true,
  "credential-unavailable": true,
  "login-denied": true,
  "login-expired": true,
  "login-failed": true,
  "login-address-mismatch": true,
  "account-mismatch": true,
  "app-unavailable": true,
  "tool-unavailable": true,
  // 这两个只由 Mcode 判断：连接器出错了没有，要不要停用它。
  "connector-failed": false,
  "connector-disabled": false,
  "source-not-found": true,
  "source-incomplete": true,
  "link-unsupported": true,
  "document-forbidden": true,
  "document-restricted": true,
  "document-removed": true,
  "document-unsupported": true,
  "document-too-large": true,
  "message-refused": true,
  "not-found": true,
  conflict: true,
  busy: true,
  interrupted: true,
  "invalid-request": true,
  // Mcode 说“出了问题”指的是自己，连接器内部出错不能也这么说。
  internal: false,
};

const REFUSALS: Record<ConnectorSendRefusal, true> = {
  "blocked-content": true,
  "unsupported-content": true,
  "too-long": true,
  "not-allowed": true,
  "needs-app": true,
  "recipient-unavailable": true,
  "conversation-gone": true,
  "quote-gone": true,
};

/** 平台说的重试时间最多信一个月。 */
const MAX_RETRY_MS = 31 * 24 * 60 * 60_000;

export const errorDataSchema = z.object({
  code: z.string(),
  detail: z.string().optional().catch(undefined),
  traceId: z.string().optional().catch(undefined),
  retryAt: z.number().optional().catch(undefined),
});

/** 连接器没有实现这个方法。可选的能力据此改用别的办法，其余按连接器出错处理。 */
export class MethodMissingError extends ConnectorError {
  constructor() {
    super("connector-failed", { detail: "invalid-output" });
  }
}

/** JSON-RPC 规定的“没有这个方法”。 */
export const METHOD_NOT_FOUND = -32_601;

/** 把连接器返回的错误换成我们的错误码。message 不看也不记，里面可能有平台返回的原文。 */
export function readWireError(error: unknown, now: number): ConnectorError {
  if (z.object({ code: z.literal(METHOD_NOT_FOUND) }).safeParse(error).success)
    return new MethodMissingError();
  const parsed = z.object({ data: errorDataSchema }).safeParse(error);
  if (!parsed.success) return connectorFailed();
  const { code, detail, traceId, retryAt } = parsed.data.data;
  if (!Object.hasOwn(ACCEPTED, code) || !ACCEPTED[code as ConnectorIssueCode])
    return connectorFailed();
  return new ConnectorError(code as ConnectorIssueCode, {
    ...(detail && isDetail(code, detail) ? { detail } : {}),
    ...(traceId && /^[\w.:-]{1,128}$/u.test(traceId) ? { traceId } : {}),
    ...(retryAt && retryAt > now && retryAt < now + MAX_RETRY_MS ? { retryAt } : {}),
  });
}

/** 只留权限名、数字这样的短码：它会显示给用户，也会写进日志。 */
function isDetail(code: string, detail: string): boolean {
  if (code === "message-refused") return Object.hasOwn(REFUSALS, detail);
  // budget 表示到了用户自己设的上限，由 Mcode 计算。
  return code !== "quota-exceeded" && /^[\w.:/-]{1,100}$/u.test(detail);
}

/** 回给连接器的错误，同样不带内部信息。 */
export function toWireError(error: unknown): { code: number; message: string; data: object } {
  const issue =
    error instanceof ConnectorError ? error.toIssue() : { code: "internal" as ConnectorIssueCode };
  return { code: -32_000, message: "request failed", data: issue };
}
