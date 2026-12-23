/**
 * connectors-shared 对外契约：连接钉钉、飞书和以后接入的产品时，界面与服务共用的类型。
 * 规则见 docs/connectors/2026-12-23-connectors-spec.md。
 */

/** 连接器自带的文字。第三方连接器也要提供两种语言，界面没有对应语言时显示英文。 */
export interface ConnectorText {
  "zh-CN": string;
  "en-US": string;
}

/** 稳定错误码；界面按 code 本地化，不显示平台返回的原文。 */
export type ConnectorIssueCode =
  // 账号
  | "signed-out"
  | "offline"
  | "rate-limited"
  | "quota-exceeded"
  | "permission-missing"
  | "blocked-by-admin"
  | "platform-changed"
  | "platform-failed"
  | "credential-unavailable"
  // 登录
  | "login-denied"
  | "login-expired"
  | "login-failed"
  | "login-address-mismatch"
  | "account-mismatch"
  | "app-unavailable"
  // 来源和单篇文档
  | "source-not-found"
  | "link-unsupported"
  | "document-forbidden"
  | "document-restricted"
  | "document-removed"
  | "document-unsupported"
  | "document-too-large"
  // 其他
  | "not-found"
  | "conflict"
  | "busy"
  | "interrupted"
  | "invalid-request"
  | "internal";

export interface ConnectorIssue {
  code: ConnectorIssueCode;
  /** 只放权限名、数字等不含公司内容的补充信息。quota-exceeded 带 budget 表示到了用户自己设的上限。 */
  detail?: string;
  /** 平台追踪号，找平台排查时用。 */
  traceId?: string;
  /** 会自动再试时，下一次的时间。 */
  retryAt?: number;
}

export type ConnectorFeature = "documents" | "messages" | "send";

/** 用户可以单独授权的一项。 */
export interface ConnectorGrant {
  id: string;
  title: ConnectorText;
  description: ConnectorText;
  feature: ConnectorFeature;
  /** false 表示不授权也能用，只是少一部分内容。 */
  required: boolean;
}

export interface ConnectorCapabilities {
  documents: {
    /** complete：能完整列出；search：只能搜索，不能据此判断少了什么。 */
    listing: "complete" | "search";
    changes: "poll" | "push";
    /** 提问时能用平台自己的搜索；会把检索词发给平台，核心据此在连接前说明。 */
    search?: true;
  } | null;
  /** 预留：收发消息还没有实现，现在的连接器都是 null。 */
  messages: { receive: "poll" | "push"; send: boolean } | null;
}

/** 连接前的说明卡，加上能力和可授权的项目。 */
export interface ConnectorDescriptor {
  /** 内置的是 dingtalk、feishu；插件带来的是“<插件 id>/<连接器 id>”。 */
  id: string;
  title: ConnectorText;
  icon: "dingtalk" | "feishu" | "generic";
  capabilities: ConnectorCapabilities;
  identity: "user" | "bot" | "app";
  /** 谁来批准，例如“本人登录后同意；企业管理员可以关闭”。 */
  approval: ConnectorText;
  limits: ConnectorText;
  /** 连接前要知道的事，例如“读取正文可能会通知组织管理员”。 */
  notices: ConnectorText[];
  /** 是否用真实账号验证过。 */
  verified: boolean;
  grants: ConnectorGrant[];
  /** 登录和授权只打开这些域名（含子域名）的 https 页面。 */
  loginHosts: string[];
  /** 后台隔多少分钟重新列一次目录；不填按 60 分钟。 */
  syncIntervalMinutes?: number;
}

export interface ConnectorGrantState {
  id: string;
  /** pending-review：已经申请，等企业管理员审核。 */
  state: "granted" | "missing" | "pending-review" | "expired";
}

/** 正在同步的知识库、文件夹或单篇文档。 */
export interface ConnectorSource {
  id: string;
  name: string;
  url: string | null;
  /** auto：从最近更新的开始自动整理；listed：只登记标题，用到时再读。 */
  readPolicy: ConnectorReadPolicy;
  /**
   * 互不重叠。listed 只登记了标题、可以整理；unreadable 也只有标题，但平台不给内容或上次没读成，
   * “全部整理”不包括它们。没整理成的和原文已删除的只算在 total 里。
   */
  counts: {
    total: number;
    ready: number;
    waiting: number;
    listed: number;
    unreadable: number;
    noAccess: number;
  };
  syncing: boolean;
  syncedAt: number | null;
  /** 上次没有列完的原因；已登记的文档照常可用。 */
  issue: ConnectorIssue | null;
}

export type ConnectorReadPolicy = "auto" | "listed";

export interface ConnectorAccount {
  id: string;
  connectorId: string;
  /** 平台没有给出姓名或组织时为 null。 */
  name: string | null;
  organization: string | null;
  signedIn: boolean;
  /** 用户在这台电脑上停用了同步；凭证还在。 */
  paused: boolean;
  /** 同一个数据目录的另一个 Mcode 正在负责同步。 */
  handledElsewhere: boolean;
  issue: ConnectorIssue | null;
  grants: ConnectorGrantState[];
  /** 提问时允许把检索词发给平台自己的搜索。 */
  platformSearch: boolean;
  /** 本月大约用了多少次接口；budget 是后台同步可以用到的上限，null 表示不限。 */
  monthlyCalls: { used: number; budget: number | null };
  syncing: boolean;
  syncedAt: number | null;
  nextSyncAt: number | null;
  /** 第一次连接的时间；平台不给姓名和组织时，靠它分清几个账号。 */
  connectedAt: number;
  sources: ConnectorSource[];
}

export interface ConnectorFormField {
  key: string;
  title: ConnectorText;
  secret: boolean;
  required: boolean;
}

/** 登录当前要用户做的事。设备码、校验值和令牌不在这里出现。 */
export type ConnectorLoginStep =
  /** 用手机扫 url 的二维码，或在任何浏览器打开它；完成后自动进入下一步。 */
  | {
      kind: "scan";
      title: ConnectorText;
      description: ConnectorText;
      url: string;
      userCode: string | null;
      expiresAt: number;
    }
  /** 在浏览器打开 url；浏览器不在这台电脑上时，把最后停下的地址粘贴回来。 */
  | {
      kind: "browser";
      title: ConnectorText;
      description: ConnectorText;
      url: string;
      callbackUrl: string;
      expiresAt: number;
    }
  | { kind: "form"; title: ConnectorText; description: ConnectorText; fields: ConnectorFormField[] }
  | { kind: "working" }
  | {
      kind: "succeeded";
      accountId: string;
      missingGrants: string[];
      /** 有一项没授权成的原因，例如那一步选了另一个组织。 */
      issue: ConnectorIssue | null;
      /** 平台写给用户的说明，按纯文本显示。 */
      note: string | null;
      /** 平台没有说这次登录的是谁：提醒用户确认用的是原来的账号。 */
      unverified: boolean;
    }
  | { kind: "failed"; issue: ConnectorIssue };

export interface ConnectorLogin {
  id: string;
  connectorId: string;
  /** 重新登录或补授权时是原账号；第一次连接成功前为 null。 */
  accountId: string | null;
  grants: string[];
  step: ConnectorLoginStep;
}

export interface ConnectorsOverview {
  connectors: ConnectorDescriptor[];
  accounts: ConnectorAccount[];
  /** 进行中的和刚结束、界面还没有关掉的登录。 */
  logins: ConnectorLogin[];
}

export interface ConnectorLoginInput {
  connectorId: string;
  /** 传入时为重新登录或补授权。 */
  accountId: string | null;
  grants: string[];
}

export type ConnectorLoginSubmission =
  | { loginId: string; kind: "callback"; url: string }
  | { loginId: string; kind: "form"; values: Record<string, string> };

/** 可以加入同步的来源。 */
export interface ConnectorSourceCandidate {
  /** 连接器自己编码的 id，原样传回 addSources。 */
  remoteId: string;
  kind: "library" | "folder" | "document";
  name: string;
  url: string | null;
  detail: string | null;
  added: boolean;
  /** 这台电脑上的另一个账号已经在同步它；再加一次，里面的文档会登记两份。 */
  addedByAccountId: string | null;
}

export interface ConnectorSourcePage {
  items: ConnectorSourceCandidate[];
  nextCursor: string | null;
}

export type ConnectorBrowseInput =
  | { accountId: string; kind: "list"; cursor: string | null }
  | { accountId: string; kind: "link"; url: string };

export interface ConnectorAddSourcesInput {
  accountId: string;
  sources: Array<Pick<ConnectorSourceCandidate, "remoteId" | "name" | "url">>;
  readPolicy: ConnectorReadPolicy;
}

/** remove：删除用户没动过的文档，改过的保留；keep：全部保留，标为已停止同步。 */
export type ConnectorDocumentDisposal = "remove" | "keep";

export type ConnectorSourceEdit =
  | { kind: "read-policy"; sourceId: string; readPolicy: ConnectorReadPolicy }
  | { kind: "read-all"; sourceId: string }
  | { kind: "remove"; sourceId: string; documents: ConnectorDocumentDisposal };

export type ConnectorAccountEdit =
  | { kind: "pause"; accountId: string; paused: boolean }
  | { kind: "platform-search"; accountId: string; enabled: boolean }
  | { kind: "monthly-budget"; accountId: string; calls: number | null }
  | { kind: "restore-documents"; accountId: string; remoteIds: string[] }
  | { kind: "sign-out"; accountId: string }
  | { kind: "remove"; accountId: string; documents: ConnectorDocumentDisposal };

export type ConnectorRemovalTarget = { sourceId: string } | { accountId: string };

/** 停止同步前给用户看的数量。 */
export interface ConnectorRemovalPreview {
  removable: number;
  userEdited: number;
  inOtherSources: number;
}

/** 用户从资料库移除、不再同步回来的在线文档。 */
export interface ConnectorExcludedDocument {
  remoteId: string;
  title: string;
}
