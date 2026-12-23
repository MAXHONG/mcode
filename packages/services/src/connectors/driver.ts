import type {
  ConnectorDescriptor,
  ConnectorFormField,
  ConnectorGrantState,
  ConnectorSourceCandidate,
  ConnectorText,
} from "@mcode/shared";
import type { RemoteContent, RemoteItem, RemoteOpenOptions } from "#src/library/remote.js";

/**
 * 连接器格式。钉钉、飞书和以后接入的产品都实现同一个 ConnectorDriver；账号、凭证存放、
 * 登录步骤、定时同步和唯一执行者由 connectors-service 负责，驱动只负责和平台说话。
 *
 * 约定：
 * - 网络请求只用 context.fetch；失败只抛 ConnectorError，不带平台返回的原文；
 * - 令牌只存在 secrets 里，不写日志、不写其他文件、不放进错误；
 * - 平台返回都是不可信数据，字段缺失或类型不对时抛 platform-changed，不猜。
 */
export interface ConnectorDriver {
  readonly descriptor: ConnectorDescriptor;
  /** 一次登录从头到尾；重新登录和补授权也走这里。取消或过期时 context.signal 会中止。 */
  signIn(
    request: ConnectorSignInRequest,
    prompter: ConnectorPrompter,
    context: ConnectorContext,
  ): Promise<ConnectorSignInResult>;
  /** 只建立对象，不联网；第一次调用能力时才连接。 */
  open(context: ConnectorSessionContext): ConnectorSession;
}

export interface ConnectorLogger {
  /** fields 只放步骤、数量、耗时、错误码和平台追踪号。 */
  info(event: string, fields?: Record<string, string | number | boolean>): void;
  warn(event: string, fields?: Record<string, string | number | boolean>): void;
}

export interface ConnectorContext {
  /** 走设置里的代理和证书；同步和读取时会计入本月次数。 */
  fetch: typeof fetch;
  logger: ConnectorLogger;
  now(): number;
  appVersion: string;
  signal: AbortSignal;
}

/** 一个账号的全部凭证，由驱动决定结构；顶层键互相独立（例如每项授权一个键）。 */
export type ConnectorSecrets = Record<string, unknown>;

export interface ConnectorSecretStore {
  /** 已退出登录时抛 signed-out。 */
  read(): Promise<ConnectorSecrets>;
  /**
   * 跨进程互斥地修改：change 拿到锁内重读的最新值，返回的值先落盘，之后才返回给调用方。
   * 刷新令牌必须放在 change 里，并先检查别的进程是不是已经刷新过。
   * change 里的请求用 context.signal，不用单次调用的 signal：中途取消会丢掉平台已经换发的新令牌。
   */
  update(
    change: (current: ConnectorSecrets) => ConnectorSecrets | Promise<ConnectorSecrets>,
  ): Promise<ConnectorSecrets>;
}

export interface ConnectorSessionContext extends ConnectorContext {
  accountId: string;
  secrets: ConnectorSecretStore;
  /** 使用中发现某项授权失效或恢复时报告，界面据此提示补授权。 */
  reportGrants(states: readonly ConnectorGrantState[]): void;
}

export interface ConnectorSignInRequest {
  /** 这次要申请的授权。 */
  grants: readonly string[];
  /** 重新登录或补授权时是现有凭证，第一次连接时为 null。 */
  current: ConnectorSecrets | null;
}

export interface ConnectorIdentity {
  /** 在这个平台上唯一且稳定的本人标识（含组织）；平台不提供时为 null。只保存它的摘要。 */
  key: string | null;
  name: string | null;
  organization: string | null;
}

export interface ConnectorSignInResult {
  identity: ConnectorIdentity;
  grants: ConnectorGrantState[];
  /** 按顶层键合并进已有凭证；没有出现的键保持不变。 */
  secrets: ConnectorSecrets;
  /** 平台给用户的说明，例如“部分权限等管理员审核”；按纯文本显示。 */
  note: string | null;
}

/** 登录过程中让用户做的事。每次调用都会替换界面上的上一步。 */
export interface ConnectorPrompter {
  /** 显示二维码和链接后立即返回，由驱动自己轮询结果。 */
  scan(step: {
    title: ConnectorText;
    description: ConnectorText;
    url: string;
    userCode: string | null;
    expiresAt: number;
  }): void;
  /** 准备接收浏览器跳回来的地址；state 由核心生成和核对。 */
  prepareCallback(): Promise<{ redirectUri: string; state: string }>;
  /** 显示登录链接并等浏览器跳回来。url 必须带上 prepareCallback 给出的两个值。 */
  browser(step: {
    title: ConnectorText;
    description: ConnectorText;
    url: string;
  }): Promise<{ code: string }>;
  form(step: {
    title: ConnectorText;
    description: ConnectorText;
    fields: ConnectorFormField[];
  }): Promise<Record<string, string>>;
  /** 用户这边已经做完，正在和平台确认。 */
  working(): void;
}

export interface ConnectorSession {
  readonly documents: ConnectorDocuments | null;
  /** 在平台撤销授权。平台不支持时返回 false，界面会告诉用户去哪里撤销。 */
  revoke(): Promise<boolean>;
  close(): Promise<void>;
}

export interface ConnectorDocumentRef {
  remoteId: string;
  remoteType: string;
}

export interface ConnectorDocumentCheck {
  remoteId: string;
  state: "present" | "removed" | "no-access";
  /** 所有者禁止复制或下载。 */
  restricted?: boolean;
}

export interface ConnectorDocuments {
  /** 可以加入同步的知识库、空间等，一页一页给。 */
  listSources(
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<{ items: Array<Omit<ConnectorSourceCandidate, "added">>; nextCursor: string | null }>;
  /** 用户粘贴的链接。不认识的抛 link-unsupported，没权限抛 document-forbidden。 */
  resolveLink(url: string, signal: AbortSignal): Promise<Omit<ConnectorSourceCandidate, "added">>;
  /**
   * 从头到尾列一遍来源里的文档，每批最多 200 篇。正常结束表示列完整了；
   * 中途任何一页失败都必须抛错，不能提前正常结束。
   */
  list(source: { remoteId: string }, signal: AbortSignal): AsyncIterable<readonly RemoteItem[]>;
  /** 逐篇核实没列到的文档；这次核实不了的不要返回。 */
  verify(
    documents: readonly ConnectorDocumentRef[],
    signal: AbortSignal,
  ): Promise<ConnectorDocumentCheck[]>;
  open(document: ConnectorDocumentRef, options: RemoteOpenOptions): Promise<RemoteContent>;
  /** 平台自己的搜索，按相关度返回 remoteId。 */
  search?(terms: readonly string[], limit: number, signal: AbortSignal): Promise<string[]>;
}
