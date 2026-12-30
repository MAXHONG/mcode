import type {
  LibraryFileFormat,
  LibraryIssue,
  LibraryIssueCode,
  LibraryRemoteReadPolicy,
} from "@mcode/shared";

/**
 * 在线文档的进出口。连接器登记标题和变化（LibraryRemote），资料库要读正文时回头调用
 * 连接器注册的读取器（RemoteDocumentReader）。资料库不认识具体产品：连接器 id、账号 id 和
 * remoteId 都是不透明字符串。规则见 docs/connectors/2026-12-23-connectors-spec.md 第 5 节。
 */

export interface RemoteDocumentRef {
  connector: string;
  accountId: string;
  /** 连接器自己编码；同一篇文档在任何来源里都必须得到同一个值。 */
  remoteId: string;
  remoteType: string;
}

/** 列目录时得到的一篇文档，不含正文。 */
export interface RemoteItem {
  remoteId: string;
  remoteType: string;
  title: string;
  url: string | null;
  format: LibraryFileFormat;
  /** 与 RemoteFacts.version 必须是同一口径，否则每次打开都会被当成“更新了”。 */
  version: string;
  /** 毫秒。 */
  modifiedAt: number;
  sizeBytes?: number;
  /** 在来源里的位置，用“ / ”连接文件夹名；在根目录时为空字符串。 */
  path: string;
  /** 平台能列出、但没有办法读正文的类型：只登记标题和链接，不排队整理，也不会去打开。 */
  unreadable?: true;
}

export interface RemoteOpenOptions {
  /** 已有的版本；相同时返回 not-modified，省一次正文请求。没有缓存时为 null。 */
  knownVersion: string | null;
  /** view：用户点开原文；answer：回答问题；read：后台整理。 */
  purpose: "view" | "answer" | "read";
  signal: AbortSignal;
}

export interface RemoteFacts {
  version: string;
  modifiedAt: number;
  title?: string;
  /** 图片、附件块等没能读出文字的部分有几处。 */
  unreadParts?: number;
}

export interface RemoteSheet {
  name: string;
  /** 列名已知时给出（多维表格）；不给就从内容里找表头（普通在线表格）。 */
  columns?: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
  /** 每行在平台上的真实行号，从 1 开始；不给按 1..n。 */
  rowNumbers?: readonly number[];
  /** 从 0 开始，两端都包含。 */
  merges?: ReadonlyArray<{ top: number; bottom: number; left: number; right: number }>;
  /** 从 0 开始的行下标。 */
  hiddenRows?: readonly number[];
  hidden?: boolean;
  /** 没有读全。界面和回答会说明，不能省略。 */
  truncated: boolean;
}

export type RemoteContent = RemoteFacts &
  (
    | { kind: "not-modified" }
    | { kind: "text"; format: "markdown" | "html" | "text"; text: string }
    | { kind: "sheets"; sheets: RemoteSheet[] }
    /** bytes 交给资料库后不再使用（会转移给解析线程）。 */
    | { kind: "file"; format: LibraryFileFormat; bytes: Uint8Array }
  );

/**
 * 由连接器实现。失败抛 LibraryError：账号不可用时用 LIBRARY_SOURCE_BLOCKED_ISSUES 里的错误码，
 * 会让这个账号的文档都停下来等；只是这一篇没读成（例如平台返回内部错误）用 open-failed。
 */
export interface RemoteDocumentReader {
  /** 只读一篇；不写磁盘，不记正文和标题。 */
  open(ref: RemoteDocumentRef, options: RemoteOpenOptions): Promise<RemoteContent>;
  /** 用平台自己的搜索缩小范围，按相关度返回 remoteId；账号关闭了平台搜索时返回空数组。 */
  search?(input: {
    accountId: string;
    terms: readonly string[];
    limit: number;
    signal: AbortSignal;
  }): Promise<string[]>;
  /**
   * until 之前不要自动整理的账号，例如到了用户设的本月上限。回答问题、用户点名和整个来源一起
   * 整理的不受影响。
   */
  automaticHolds?(): Promise<Array<{ accountId: string; until: number }>>;
}

/** 来源暂时不可用：不算文档的问题，恢复后继续。 */
export const LIBRARY_SOURCE_BLOCKED_ISSUES: ReadonlySet<LibraryIssueCode> = new Set([
  "source-signed-out",
  "source-offline",
  "source-rate-limited",
  "source-quota-exceeded",
  "source-disabled",
]);

/** disabled：插件带来的连接器停用、卸载了，或反复出错被停下。 */
export type RemoteAccountState = "ready" | "signed-out" | "disabled" | "offline" | "limited";

export interface RemoteAccountRef {
  connector: string;
  accountId: string;
}

export interface RemoteScope extends RemoteAccountRef {
  id: string;
  remoteId: string;
  name: string;
  url: string | null;
  readPolicy: LibraryRemoteReadPolicy;
  /** 互不重叠；listed 是可以整理的，unreadable 只有标题、读不了内容。 */
  counts: {
    total: number;
    ready: number;
    waiting: number;
    listed: number;
    unreadable: number;
    noAccess: number;
  };
  syncedAt: number | null;
  /** 上次没有列完的原因。 */
  issue: LibraryIssue | null;
}

export interface RemoteScopeInput extends RemoteAccountRef {
  remoteId: string;
  name: string;
  url: string | null;
  /** 已经在同步的来源保持原来的方式。 */
  readPolicy: LibraryRemoteReadPolicy;
}

export type RemoteRemovalTarget = { scopeId: string } | RemoteAccountRef;

export interface RemoteSyncSummary {
  added: number;
  updated: number;
  unchanged: number;
  excluded: number;
  /** 缺少标识、没法登记而跳过的。一篇不合格不能让整个来源都列不下去。 */
  invalid: number;
}

/** 连接器登记在线文档的唯一入口。都是进程内调用，不经过 RPC。 */
export interface LibraryRemote {
  /** 返回解绑函数；同一个连接器重复注册抛 conflict。 */
  bindReader(connector: string, reader: RemoteDocumentReader): () => void;

  listScopes(account?: RemoteAccountRef): Promise<RemoteScope[]>;
  /** 同一来源再次加入时认回原来的文档，用户的修改都还在。 */
  addScope(input: RemoteScopeInput): Promise<{ scopeId: string }>;
  setReadPolicy(scopeId: string, readPolicy: LibraryRemoteReadPolicy): Promise<void>;
  /** 把只登记了标题的文档排队整理。用户主动要求的不受每日上限约束。 */
  requestReading(
    target: { scopeId: string } | { documentIds: readonly string[] },
    reason: "user" | "answer",
  ): Promise<{ queued: number }>;

  /** 开始列目录。同一来源后开始的一次使先前的作废（之后写入抛 conflict）。 */
  beginSync(scopeId: string): Promise<{ generation: number }>;
  /** 每批最多 200 篇，一个事务。 */
  syncDocuments(input: {
    scopeId: string;
    generation: number;
    items: readonly RemoteItem[];
  }): Promise<RemoteSyncSummary>;
  /**
   * complete 表示从头到尾列完了，返回这次没见到的文档，由连接器逐篇核实。
   * 中断、限流或只能搜索时传 false，不判断少了什么。
   */
  finishSync(input: {
    scopeId: string;
    generation: number;
    complete: boolean;
    issue?: LibraryIssue;
  }): Promise<{ unseen: RemoteDocumentRef[] }>;
  /** 核实结果。present：还在，只是不在原来的来源里了。没核实到的不要传。 */
  reportDocuments(
    items: ReadonlyArray<
      RemoteDocumentRef & {
        state: "present" | "removed" | "no-access";
        issue?: "source-forbidden" | "source-restricted";
      }
    >,
  ): Promise<void>;

  /** 账号不可用时延后它排队中的文档，回答时说明没有核对原文；ready 时继续。可以重复调用。 */
  setAccountState(
    account: RemoteAccountRef,
    state: RemoteAccountState,
    retryAt?: number,
  ): Promise<void>;
  /** 用户重新登录过，授权可能变了：以前打开时被拒绝的文档重新来过。 */
  retryDenied(account: RemoteAccountRef): Promise<void>;

  previewRemoval(
    target: RemoteRemovalTarget,
  ): Promise<{ removable: number; userEdited: number; inOtherScopes: number }>;
  /** remove：删除用户没动过的，改过的保留为“已停止同步”；keep：全部保留。 */
  removeScopes(
    target: RemoteRemovalTarget,
    documents: "remove" | "keep",
  ): Promise<{ removed: number; kept: number }>;

  /** 用户在资料库里移除、不再同步回来的文档。 */
  listExcluded(account: RemoteAccountRef): Promise<Array<{ remoteId: string; title: string }>>;
  restoreExcluded(account: RemoteAccountRef, remoteIds: readonly string[]): Promise<void>;
}
