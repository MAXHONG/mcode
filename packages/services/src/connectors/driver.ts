import type {
  ConnectorDescriptor,
  ConnectorFormField,
  ConnectorGrantState,
  ConnectorIssue,
  ConnectorSourceCandidate,
  ConnectorText,
  EditableKind,
} from "@mcode/shared";
import type { RemoteContent, RemoteItem, RemoteOpenOptions } from "#src/library/remote.js";
import type { ConnectorEditing } from "./editing.js";
import type { ConnectorDocumentRef, RecognizedDocument } from "./editingData.js";
import type { ConnectorMessages } from "./messages.js";

export type { ConnectorDocumentRef };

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
  /**
   * 是不是自己产品的网址，不联网、不用登录；不是自己的返回 null。有 editing 的连接器必须实现。
   */
  recognizeDocument?(url: string): RecognizedDocument | null;
  /** 登记过的一篇是哪一种，不联网；editing 处理不了的（普通文件、脑图等）为 null。有 editing 的必须实现。 */
  editableKind?(document: ConnectorDocumentRef): EditableKind | null;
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
  /**
   * 只属于这个账号的本机目录，给要自己保存文件的官方工具用；用到时由驱动创建，权限 0700。
   * 登录时是临时目录，登录成功后如果它存在，就整个改名成账号的目录，因此里面不能记绝对路径。
   * 退出登录后由核心删除。
   */
  directory: string;
  /** 所有账号共用的官方工具，按写死的校验值核对过才放进来；不放用户资料。 */
  toolsDirectory: string;
  /** 启动官方工具时要带的代理和证书设置；没有设置时为空。 */
  proxyEnvironment(): Promise<Record<string, string>>;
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
  /** 自己联网、不用 fetch 的连接器（插件进程）报告又发了几次请求，计入本月次数。 */
  countCalls?(calls: number): void;
}

export interface ConnectorSignInRequest {
  /** 这次要申请的授权。 */
  grants: readonly string[];
  /** 重新登录或补授权时是现有凭证；第一次连接时为 null，或者是上次 keep 留下的。 */
  current: ConnectorSecrets | null;
  /**
   * 现有账号的凭证，第一次连接时为 null。要用现有的令牌（例如核对是不是同一个人）从这里取，不用 current：
   * 后台可能已经刷新过。刷新用自己的 signal，取消登录时不能打断。
   */
  secrets: ConnectorSecretStore | null;
  /**
   * 已经能用的一步，核心马上存下来，之后取消、过期、退出都不丢。secrets 只放这一步新拿到的；存过的
   * 不要在后面的 save 或返回值里再给一遍，后台可能已经刷新过。抛出的错误（换了人、凭证存不了）不要
   * 接住，整次登录就此结束。用过 context.directory 之后不能再调用。
   */
  save(result: ConnectorSignInResult): Promise<void>;
  /**
   * 还不能用、下次可以接着用的，例如刚建好、本人还没授权的应用。只在第一次连接时保存，下次第一次
   * 连接时放进 current，只给一次；登录成功后删除。
   */
  keep(secrets: ConnectorSecrets): Promise<void>;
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
  /** 登录成了、但有一项授权没成时的原因；整次都没成就直接抛错。 */
  issue?: ConnectorIssue;
  /**
   * 分几步授权、又没有办法核对是不是同一个人时为 true，提醒用户自己确认；这次没有换人的可能时为 false。
   * 没有写时，给原有的账号登录又问不出是谁的，按 true 算。
   */
  unverified?: boolean;
}

export interface ConnectorProgress {
  text: ConnectorText;
  /** 0 到 1；不知道时为 null。 */
  ratio: number | null;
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
    /** 这一项之后还要用户做几项；浏览器等得太久时写给用户看。 */
    remaining?: number;
  }): Promise<{ code: string }>;
  form(step: {
    title: ConnectorText;
    description: ConnectorText;
    /** 上一次填的内容哪里不对。 */
    problem?: ConnectorText;
    fields: ConnectorFormField[];
  }): Promise<Record<string, string>>;
  /** 继续之前要用户同意的事；用户同意后返回，取消时抛错。 */
  confirm(step: {
    title: ConnectorText;
    description: ConnectorText;
    action: ConnectorText;
  }): Promise<void>;
  /** 用户这边已经做完，正在和平台确认。要等得久的（例如下载）带上进度，可以反复调用。 */
  working(progress?: ConnectorProgress): void;
}

export interface ConnectorSession {
  readonly documents: ConnectorDocuments | null;
  /** 没有消息能力时不提供。没有授权消息时也要提供，用到时抛 permission-missing。 */
  readonly messages?: ConnectorMessages;
  /** 能用在公司文档助手里的提供，说明卡的 capabilities 也要写 documents.editing。 */
  readonly editing?: ConnectorEditing;
  /** 在平台撤销授权。平台不支持时返回 false。能不能撤销要写进说明卡，界面不会当场再提醒。 */
  revoke(): Promise<boolean>;
  close(): Promise<void>;
}

export interface ConnectorDocumentCheck {
  remoteId: string;
  state: "present" | "removed" | "no-access";
  /** 所有者禁止复制或下载。 */
  restricted?: boolean;
}

/** 可以加入同步的来源；是不是已经加过由核心判断。 */
export type ConnectorSourceOffer = Omit<
  ConnectorSourceCandidate,
  "added" | "addedByAccountId" | "sourceId"
> & {
  /** remoteId 只在这个账号里有意义，例如“我的文档”：别的账号有相同的 id 也不是同一处。 */
  personal?: true;
  /** 第一次连接时默认同步。一个都没标的连接器让用户自己选。 */
  suggested?: true;
};

export interface ConnectorDocuments {
  /** 不联网就知道的来源，例如“我的文档”。第一次自动选来源时，后面的列不出来也照样有它。 */
  readonly ownSources?: readonly ConnectorSourceOffer[];
  /** 可以加入同步的知识库、空间等，一页一页给。 */
  listSources(
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<{ items: ConnectorSourceOffer[]; nextCursor: string | null }>;
  /** 用户粘贴的链接。不认识的抛 link-unsupported，没权限抛 document-forbidden。 */
  resolveLink(url: string, signal: AbortSignal): Promise<ConnectorSourceOffer>;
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
  /** 平台自己的搜索，按相关度返回 remoteId。实现了它，说明卡的 capabilities 也要写 search。 */
  search?(terms: readonly string[], limit: number, signal: AbortSignal): Promise<string[]>;
}
