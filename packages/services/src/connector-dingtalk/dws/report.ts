import { ConnectorError, type ConnectorIssueCode } from "@mcode/shared";
import { isObject, type JsonObject, optionalText } from "../shape.js";
import type { ProcessOutput } from "./process.js";

/**
 * 一次失败接下来怎么办：
 * - throttled、transient：等一会儿再试；
 * - unauthorized：像是登录失效，要先核实；
 * - forbidden：没有权限读这个对象；
 * - unentitled：账号没有按时间搜索全部消息的权益，换逐个会话的办法；
 * - rejected：命令没有执行，参数或确认不对；
 * - final：再试也一样。
 */
export type DwsFailureKind =
  | "throttled"
  | "transient"
  | "unauthorized"
  | "forbidden"
  | "unentitled"
  | "rejected"
  | "final";

/** dws 的三种错误形状归一之后的样子。message 只用来判断，不外传、不进日志。 */
export interface DwsReport {
  exitCode: number | null;
  reason: string;
  serverCode: string;
  message: string;
  /** dws 确定请求没有发出去。 */
  neverSent: boolean;
  /** dws 明确说再试也没用。 */
  hopeless: boolean;
  /** dws 明确说可以再试。 */
  temporary: boolean;
  retryAt: number | null;
  traceId?: string;
}

export class DwsFailure extends ConnectorError {
  constructor(
    code: ConnectorIssueCode,
    readonly kind: DwsFailureKind,
    readonly report: DwsReport,
    extra: { detail?: string; retryAt?: number } = {},
  ) {
    super(code, { ...extra, traceId: report.traceId });
  }

  /** 进日志的只有退出码、原因和平台的错误码。 */
  get fields(): Record<string, string | number> {
    const { exitCode, reason, serverCode } = this.report;
    return { exit: exitCode ?? -1, reason: safeCode(reason), platformCode: safeCode(serverCode) };
  }
}

/** 官方更新日志建议限流后等约 10 秒；平台给出的等待时间 dws 不透露，等久一点。 */
export const THROTTLED_MS = 30_000;

/** 成功时返回输出的 JSON 对象；失败抛 DwsFailure。退出码为 0 也可能是失败。 */
export function readResult(output: ProcessOutput, now: number): JsonObject {
  const body = parseObject(output.stdout);
  if (output.exitCode === 0 && !output.timedOut) {
    if (!body) throw new ConnectorError("platform-changed");
    if (body.ok !== false && body.success !== false) return body;
  }
  throw classify(readReport(output, body), now);
}

export function readReport(output: ProcessOutput, body: JsonObject | null): DwsReport {
  const base = {
    exitCode: output.exitCode,
    neverSent: false,
    hopeless: false,
    temporary: false,
    retryAt: null,
  };
  if (output.timedOut)
    return { ...base, reason: "wall_clock_timeout", serverCode: "", message: "" };
  // 统一信封的命令把错误写在 stdout，其余写在 stderr。
  if (body?.ok === false && isObject(body.error)) {
    return fromFields(base, body.error, "subtype", "upstream_code");
  }
  const notice = parseNotice(output.stderr);
  if (isObject(notice?.error)) return fromFields(base, notice.error, "reason", "server_error_code");
  const code = optionalText(notice ?? {}, "code") ?? "";
  if (/^(?:PAT|AGENT_CODE)_/u.test(code))
    return { ...base, reason: "personal_authorization", serverCode: code, message: "" };
  if (body?.success === false) {
    const serverCode = optionalText(body, "errorCode") ?? "";
    return { ...base, reason: "business_error", serverCode, message: allText(body) };
  }
  return { ...base, reason: "unparseable", serverCode: "", message: "" };
}

function fromFields(
  base: Pick<DwsReport, "exitCode">,
  error: JsonObject,
  reasonKey: string,
  codeKey: string,
): DwsReport {
  const retryAt = Date.parse(optionalText(error, "next_retry_at") ?? "");
  // 有的命令没有 reason，原因写在文字最前面的方括号里。
  const prefix = /^\[([A-Z_]+)\] /u.exec(optionalText(error, "message") ?? "")?.[1];
  const reason = optionalText(error, reasonKey) ?? prefix ?? optionalText(error, "category") ?? "";
  // 翻到第二页以后才失败时，dws 换成自己的原因，平台真正的状态只留在 cause 里。
  const status = INCOMPLETE.test(reason)
    ? /\breturned HTTP (\d{3})\b/u.exec(optionalText(error, "cause") ?? "")?.[1]
    : undefined;
  return {
    ...base,
    reason: status ? `http_${status}` : reason,
    serverCode: optionalText(error, codeKey) ?? "",
    message: allText(error),
    neverSent: error.execution_started === false,
    hopeless: error.retryable === false,
    temporary: error.retryable === true,
    retryAt: Number.isFinite(retryAt) ? retryAt : null,
    traceId: optionalText(error, "trace_id") ?? undefined,
  };
}

/** 原因散在几个字段里，合起来判断。 */
function allText(source: JsonObject): string {
  return ["message", "cause", "hint", "friendly_hint", "friendlyHint", "errorMsg", "subtype"]
    .map((key) => optionalText(source, key) ?? "")
    .join("\n");
}

const INCOMPLETE = /^(?:pagination_partial_failure|chat_messages_incomplete)$/u;
const UNREACHABLE =
  /^(?:NETWORK_TIMEOUT|NETWORK_UNREACHABLE|connection_refused|connection_reset|dns_resolution_failed|tls_timeout|io_timeout|http_client_timeout|request_timeout|request_failed|network_\w+|tls_\w+|certificate_\w+|x509_\w+|wall_clock_timeout)$/u;
const UNREACHABLE_TEXT =
  /dial tcp|no such host|connection (?:refused|reset)|network is unreachable|i\/o timeout|deadline exceeded|proxyconnect|x509|\bEOF\b/iu;
export function unreachable(message: string): boolean {
  return UNREACHABLE_TEXT.test(message);
}

const THROTTLED = /频繁|频率(?:过高|超限)|限流|flow ?control|throttl|rate.?limit|\bqps\b/iu;
const TEMPORARY =
  /^(?:http_5\d\d|MCP_SERVER_ERROR|LOCK_TIMEOUT|tools_call_jsonrpc_internal_error)$/u;
const NOT_SIGNED_IN =
  /^(?:http_401|AUTH_NOT_CONFIGURED|AUTH_TOKEN_EXPIRED|AUTH_PERMISSION_DENIED)$/u;
const BLOCKED = /^(?:CLI_ORG_NOT_AUTHORIZED|TOKEN_VERIFIED_FAILED|PAT_ORG_POLICY_DENIED)$/u;
/** 本机目录里没有这次登录：目录被清掉了，或者已经在别处退出。 */
const NO_PROFILE = /^(?:organization|profile|historical profile for organization) .+ not found$/mu;
const FORBIDDEN = /forbidden|no_?permission|permission_?denied|无权限|没有权限|权限不足/iu;

/** 顺序不能调换：限流、权益和管理员限制都以业务错误或 403 的样子出现。 */
export function classify(report: DwsReport, now: number): DwsFailure {
  const { reason, serverCode, message, exitCode } = report;
  const as = (
    code: ConnectorIssueCode,
    kind: DwsFailureKind,
    extra?: { detail?: string; retryAt?: number },
  ) => new DwsFailure(code, kind, report, extra);

  if (reason === "http_429" || THROTTLED.test(`${serverCode}\n${message}`))
    return as("rate-limited", "throttled", { retryAt: report.retryAt ?? now + THROTTLED_MS });
  if (message.includes("消息搜索权益"))
    return as("permission-missing", "unentitled", { detail: "message-search" });
  if (BLOCKED.test(serverCode))
    return as("blocked-by-admin", "final", {
      detail: serverCode === "CLI_ORG_NOT_AUTHORIZED" ? "org-switch" : "other",
    });
  if (reason === "personal_authorization")
    return as("permission-missing", "final", { detail: "personal-authorization" });
  if (UNREACHABLE.test(reason) || (exitCode !== 0 && unreachable(message)))
    return as("offline", "transient");
  if (
    NOT_SIGNED_IN.test(reason) ||
    (exitCode === 3 && NO_PROFILE.test(message)) ||
    ((exitCode === 2 || exitCode === 5) && /access token|refresh_token|登录/iu.test(message))
  )
    return as("permission-missing", "unauthorized");
  if (reason === "http_403" || FORBIDDEN.test(`${serverCode}\n${message}`))
    return as("blocked-by-admin", "forbidden", { detail: "other" });
  if (exitCode === 3) return as("platform-changed", "rejected");
  if (report.temporary || TEMPORARY.test(reason)) return as("platform-failed", "transient");
  return as("platform-failed", "final");
}

/**
 * 本机看登录是好的，平台却一直拒绝。令牌到期后换新的时候会有定论，在那之前不能删掉登录。
 * 换令牌被拒绝和真的没有权限都会写成 AUTH_PERMISSION_DENIED，到这里只剩后一种。
 */
export function stillRejected({ report }: DwsFailure): DwsFailure {
  return report.reason === "AUTH_PERMISSION_DENIED"
    ? new DwsFailure("blocked-by-admin", "forbidden", report, { detail: "other" })
    : new DwsFailure("platform-failed", "final", report);
}

export function parseObject(text: string): JsonObject | null {
  try {
    const value: unknown = JSON.parse(text, keepLargeIntegers);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** 会话列表的游标是 64 位整数，换成数字会丢掉末几位，从错误的位置续页；这样的整数保留原文。 */
function keepLargeIntegers(_key: string, value: unknown, context?: { source?: string }): unknown {
  const inexact = Number.isInteger(value) && !Number.isSafeInteger(value);
  return inexact ? (context?.source ?? value) : value;
}

/** stderr 里混着进度文字和运行库的噪声：错误对象从行首开始，占一行或者一直到结尾。 */
function parseNotice(text: string): JsonObject | null {
  for (const { index } of text.matchAll(/^\{/gmu)) {
    const rest = text.slice(index);
    const found = parseObject(rest) ?? parseObject(rest.split("\n", 1)[0] ?? "");
    if (found) return found;
  }
  return null;
}

function safeCode(code: string): string {
  return /^[\w.-]{1,80}$/u.test(code) ? code : "";
}
