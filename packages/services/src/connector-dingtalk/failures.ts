import { ConnectorError, type ConnectorIssueCode } from "@mcode/shared";

/**
 * 一次失败接下来怎么办：
 * - throttled：整个账号一起放慢；
 * - busy：平台一时忙不过来，隔一两秒就好；
 * - held：前面的请求刚被限流，这一次还没发出去，等到允许时再发；
 * - unauthorized：令牌不被接受，换新后再试一次；
 * - not-ready、transient：稍等再试；
 * - final：再试也一样。
 */
export type FailureKind =
  | "throttled"
  | "busy"
  | "held"
  | "unauthorized"
  | "not-ready"
  | "transient"
  | "final";

export class ToolFailure extends ConnectorError {
  readonly retryAfterMs?: number;
  /** 平台的错误码，只用于日志和分页恢复。 */
  readonly platformCode?: string;

  constructor(
    code: ConnectorIssueCode,
    readonly kind: FailureKind,
    extra: {
      traceId?: string;
      detail?: string;
      retryAfterMs?: number;
      platformCode?: string;
    } = {},
  ) {
    super(code, { traceId: extra.traceId, detail: extra.detail });
    this.retryAfterMs = extra.retryAfterMs;
    this.platformCode = extra.platformCode;
  }
}

export interface PlatformFailure {
  code: string;
  message: string;
  traceId?: string;
  retryable: boolean;
}

const RATE_LIMITED = new Set([
  "invalidRequest.rateLimited",
  "RATE_LIMIT_ERROR",
  "RATE_LIMIT_EXCEEDED",
]);
/**
 * 在线表格请求密集时返回 THREADPOOL_BUSY：没有排上队，这一次没有做。官方命令行也是隔不到一秒再发，码写在
 * 哪个字段没有说明，所以码和文案都看。
 */
const BUSY = /THREADPOOL|(?<![a-z])BUSY(?![a-z])|TOO[\s_]MANY[\s_]REQUESTS|繁忙/iu;
const TOKEN_REJECTED = new Set([
  "TOKEN_VERIFIED_FAILED",
  "USER_TOKEN_ILLEGAL",
  "DWS_SERVICE_UNAUTHORIZED",
  "DWS_AUTH_SERVICE_FAILED",
]);
const SERVICE_GONE = new Set(["MCP_UNPUBLISHED", "MCP_UNAVAILABLE", "NO_TOOLS"]);
const BLOCKED_BY_ADMIN = new Set(["PERMISSION_DENIED", "USER_NOT_IN_ORG"]);
const FORBIDDEN = new Set(["NO_PERMISSION", "FORBIDDEN"]);
/** 各服务说“没有权限”时用的码不一样，有的只在文案里说。 */
const FORBIDDEN_MESSAGE =
  /无权限|没有(?:访问|查看|阅读)?权限|权限不足|需要您具备|及以上角色|no permission|permission denied/iu;
/** 后一个是 AI 表格还在用旧的评论服务，接口读不了也写不了。 */
const UNSUPPORTED = new Set(["invalidRequest.document.typeIllegal", "COMMENT_LEGACY_UNSUPPORTED"]);
/** 不在了的只是其中一条记录、一列、一个视图，不能当成整篇文档已删除。 */
const PART_MISSING = /(?:record|field|option|view)[._]?not[._]?found$/iu;
/** 分页期间数据变了：已经取到的都作废，要从第一页重新读，原样重试没有用。 */
const STALE_CURSOR = new Set([
  "INVALID_CURSOR",
  "CURSOR_SNAPSHOT_CHANGED",
  "QUERY_RECORDS_INCOMPLETE",
]);
/** 上游超时和内部错误，读操作可以再试。 */
const TRANSIENT_CODE = /^(?:HSF.*|.*time_?out.*|NETWORK_ERROR|999|systemError.*)$/iu;
const INVALID_ARGUMENTS = new Set([
  "invalidRequest.inputArgs.invalid",
  "invalidRequest.argument.illegal",
]);

/**
 * 顺序不能调换：限流码以 invalidRequest. 开头，“表格太大”以 forbidden. 开头，
 * 先按前缀分会把它们当成参数错误和没有权限。
 * targeted 表示这次调用指向某一篇文档或某个知识库；不指向任何对象却没有权限，只能是被管理员限制了。
 */
export function classifyFailure(failure: PlatformFailure, targeted: boolean): ToolFailure {
  const { code, message } = failure;
  const as = (issue: ConnectorIssueCode, kind: FailureKind = "final") =>
    new ToolFailure(issue, kind, { traceId: failure.traceId, platformCode: safeCode(code) });

  if (RATE_LIMITED.has(code) || message.includes("频率超限")) {
    return as("rate-limited", "throttled");
  }
  if (BUSY.test(code) || BUSY.test(message)) return as("rate-limited", "busy");
  if (code === "forbidden.document.sizeOverLimit") return as("document-too-large");
  if (TOKEN_REJECTED.has(code)) return as("signed-out", "unauthorized");
  if (SERVICE_GONE.has(code) || /MCP\s*不存在|未找到指定工具/u.test(message)) {
    return as("platform-changed");
  }
  if (BLOCKED_BY_ADMIN.has(code)) return as("blocked-by-admin");
  if (/(?:禁止|不允许)(?:复制|下载|导出)/u.test(message)) return as("document-restricted");
  if (code.startsWith("forbidden.") || FORBIDDEN.has(code) || FORBIDDEN_MESSAGE.test(message)) {
    return as(targeted ? "document-forbidden" : "blocked-by-admin");
  }
  if (message.includes("尚未就绪")) return as("platform-failed", "not-ready");
  if (UNSUPPORTED.has(code)) return as("document-unsupported");
  if (PART_MISSING.test(code)) return as("not-found");
  if (isMissing(code, message)) return as("document-removed");
  if (INVALID_ARGUMENTS.has(code)) return as("platform-changed");
  if (STALE_CURSOR.has(code)) return as("platform-failed");
  if (failure.retryable || TRANSIENT_CODE.test(code) || /HSF|time_?out/iu.test(message)) {
    return as("platform-failed", "transient");
  }
  return as("platform-failed");
}

/** 这些情况下后面的请求也会失败，不能当成“这一项问不出来”略过。 */
const ACCOUNT_TROUBLES = new Set<ConnectorIssueCode>([
  "offline",
  "rate-limited",
  "signed-out",
  "permission-missing",
  "interrupted",
]);

/** 只是附带的一次查询没有结果，已经读到的正文照用，由调用方写明“可能没有读全”。 */
export function isInconclusive(error: unknown): boolean {
  return error instanceof ConnectorError && !ACCOUNT_TROUBLES.has(error.code);
}

export function isStaleCursor(error: unknown): boolean {
  return error instanceof ToolFailure && STALE_CURSOR.has(error.platformCode ?? "");
}

/** 钉钉没有公开“不存在”的错误码，只能同时看码和文案；都对不上时不当成已删除。 */
function isMissing(code: string, message: string): boolean {
  return (
    /not_?(?:found|exists?)|deleted/iu.test(code) ||
    /(?:文档|文件夹?|节点|知识库)(?:不存在|(?:或)?已(?:被|经)?删除)/u.test(message)
  );
}

/** 平台返回的码会进日志，只留下正常的错误码字符。 */
function safeCode(code: string): string | undefined {
  return /^[\w.-]{1,80}$/u.test(code) ? code : undefined;
}
