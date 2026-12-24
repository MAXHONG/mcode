import { ConnectorError, type ConnectorIssue, type ConnectorIssueCode } from "@mcode/shared";
import { fieldsOf, type Fields } from "./payload.js";

/** 平台明确返回的失败。 */
export class FeishuApiError extends ConnectorError {
  constructor(
    code: ConnectorIssueCode,
    /** 只供驱动内部区分情况；响应读不懂时为 0。 */
    readonly platformCode: number,
    /** 平台暂时出错，隔一会儿原样再发一次可能就好。 */
    readonly transient: boolean,
    extra: Omit<ConnectorIssue, "code"> = {},
  ) {
    super(code, extra);
  }
}

export function isTransient(error: unknown): error is ConnectorError {
  if (error instanceof FeishuApiError) return error.transient;
  return error instanceof ConnectorError && error.code === "offline";
}

/** 整个来源（或粘贴的链接）不存在，和已经登记的一篇文档被删除是两回事。 */
export function asSourceFailure(error: unknown): unknown {
  return error instanceof ConnectorError && error.code === "document-removed"
    ? new ConnectorError("source-not-found", { traceId: error.traceId })
    : error;
}

export interface FeishuResponse {
  status: number;
  headers: Headers;
  body: Uint8Array;
}

/** 平台追踪号来自响应头或响应体，只认短的字母数字，防止带进别的内容。 */
export function traceOf(headers: Headers, logId?: unknown): { traceId?: string } {
  const value = typeof logId === "string" && logId ? logId : headers.get("x-tt-logid");
  return value && /^[\w-]{1,80}$/u.test(value) ? { traceId: value } : {};
}

/** 读出 JSON 对象。读不出来多半是网关的错误页，可以再试；404 说明接口已经不在了。 */
export function readJson({ status, headers, body }: FeishuResponse): Fields {
  try {
    return fieldsOf(JSON.parse(new TextDecoder().decode(body)));
  } catch {
    const code = status === 429 ? "rate-limited" : status >= 500 ? "platform-failed" : null;
    throw new FeishuApiError(code ?? "platform-changed", 0, status !== 404, traceOf(headers));
  }
}

/** token-invalid：换一个访问令牌再试一次；transient：平台暂时出错，隔一会儿再试。 */
export type FailureKind = ConnectorIssueCode | "token-invalid" | "transient";

const KINDS: ReadonlyArray<readonly [FailureKind, readonly number[]]> = [
  ["token-invalid", [99991661, 99991663, 99991664, 99991668, 99991671, 99991677, 1274011]],
  ["app-unavailable", [99991662, 99991673, 99991543, 230006, 231204, 232004, 232025, 232034]],
  ["permission-missing", [99991672, 99991676, 99991679]],
  ["rate-limited", [99991400, 1061045, 1254290, 90217, 1277001, 1063006, 230020, 1310217, 1310235]],
  ["quota-exceeded", [99991403]],
  ["blocked-by-admin", [99991401, 21000, 21001, 90003087, 90003088]],
  [
    "document-removed",
    [
      1061003, 1061007, 1063005, 1770002, 1770003, 2889906, 2889914, 1310214, 1310249, 90214, 90304,
      90305, 1254040, 91402, 131005, 970005, 1069304, 1069305, 1068404,
    ],
  ],
  [
    "document-forbidden",
    [
      1061004, 1063002, 1770032, 2889902, 1310213, 90213, 90303, 1254302, 91403, 131006, 970003,
      230002, 230013, 230027, 230050, 230073, 232011, 1254304, 1068400, 1069303,
    ],
  ],
  ["document-restricted", [231203]],
  ["not-found", [230011, 230034, 230110, 232006, 232009, 1069307]],
  /** 写的时候目标已经被别人改了：版本太旧、记录或列没了、同名的视图已经有了。 */
  ["conflict", [1770021, 1254043, 1254045, 1254020, 1310238, 1310240]],
  ["document-unsupported", [970002]],
  ["document-too-large", [1254030, 90221, 2889925, 1770033]],
  [
    "transient",
    [
      1061001, 1066001, 1066002, 1771001, 1315201, 1315203, 1315210, 1254036, 1254291, 1254607,
      1255001, 1255002, 1255003, 1255004, 1255005, 1255040, 1254002, 131001, 131007, 90203, 90228,
      90235, 90242, 91201, 1771002, 1771003, 1771004, 1771005, 1771006, 1064230, 1069301, 1069399,
    ],
  ],
  /** 参数被拒绝：请求是程序拼的，说明接口的要求变了。 */
  [
    "platform-changed",
    [
      99992402, 1061002, 1064001, 1770001, 131002, 90202, 1310251, 1274001, 1274002, 1254003,
      230001, 232001, 1069302,
    ],
  ],
];

const KIND_BY_CODE: ReadonlyMap<number, FailureKind> = new Map(
  KINDS.flatMap(([kind, codes]) => codes.map((code) => [code, kind] as const)),
);

export function failureKind(code: number, status: number): FailureKind {
  const known = KIND_BY_CODE.get(code);
  if (known) return known;
  if (status === 429) return "rate-limited";
  return status >= 500 ? "transient" : "platform-failed";
}

/** 只影响这一次的内容，不是账号、网络或授权的问题：少一点内容，其余照常。 */
export function isLocalFailure(error: unknown): error is ConnectorError {
  return error instanceof ConnectorError && !ACCOUNT_ISSUES.has(error.code);
}

/** 与具体哪篇文档、哪个会话无关的失败。 */
const ACCOUNT_ISSUES: ReadonlySet<ConnectorIssueCode> = new Set([
  "signed-out",
  "offline",
  "rate-limited",
  "quota-exceeded",
  "blocked-by-admin",
  "app-unavailable",
  "credential-unavailable",
  "interrupted",
]);

/** 下个月 1 日零点（北京时间）：平台在这时清零本月次数。 */
export function nextQuotaReset(now: number): number {
  const beijing = new Date(now + BEIJING_OFFSET_MS);
  return Date.UTC(beijing.getUTCFullYear(), beijing.getUTCMonth() + 1, 1) - BEIJING_OFFSET_MS;
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
