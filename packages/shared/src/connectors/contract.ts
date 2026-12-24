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
  /** 官方命令行工具下载、校验或启动失败；detail 为 unsupported 表示官方没有这个系统的版本。 */
  | "tool-unavailable"
  // 来源和单篇文档
  | "source-not-found"
  | "link-unsupported"
  | "document-forbidden"
  | "document-restricted"
  | "document-removed"
  | "document-unsupported"
  | "document-too-large"
  // 发消息；确定没有发出去
  | "message-refused"
  // 其他
  | "not-found"
  | "conflict"
  | "busy"
  | "interrupted"
  | "invalid-request"
  | "internal";

/**
 * message-refused 的原因，写在 detail 里。blocked-content 是平台不让发，unsupported-content 是官方工具
 * 发不了（例如钉钉的组合表情）。needs-app 表示平台要求先把应用加进群。
 */
export type ConnectorSendRefusal =
  | "blocked-content"
  | "unsupported-content"
  | "too-long"
  | "not-allowed"
  | "needs-app"
  | "recipient-unavailable"
  | "conversation-gone"
  | "quote-gone";

export interface ConnectorIssue {
  code: ConnectorIssueCode;
  /** 只放权限名、数字等不含公司内容的补充信息。quota-exceeded 带 budget 表示到了用户自己设的上限。 */
  detail?: string;
  /** 平台追踪号，找平台排查时用。 */
  traceId?: string;
  /** 会自动再试时，下一次的时间。 */
  retryAt?: number;
}

/** edit：修改文档；comments：读评论、回复评论。都不包含读正文，读正文归 documents。 */
export type ConnectorFeature = "documents" | "messages" | "send" | "edit" | "comments";

/** 用户可以单独授权的一项。 */
export interface ConnectorGrant {
  id: string;
  title: ConnectorText;
  description: ConnectorText;
  feature: ConnectorFeature;
  /** 用同一类功能（feature）时必须有；false 表示不授权也能用，只是少一部分内容。 */
  required: boolean;
  /** 第一次连接默认只申请标了它的几项；一项都没标的连接器先让用户选。只有内置连接器写。 */
  initial?: true;
  /** 授权前要在运行 Mcode 的电脑上准备什么，例如下载官方工具；必须写在开始按钮旁边。 */
  setup?: ConnectorText;
}

export interface ConnectorCapabilities {
  documents: {
    /** complete：能完整列出；search：只能搜索，不能据此判断少了什么。 */
    listing: "complete" | "search";
    changes: "poll" | "push";
    /** 提问时能用平台自己的搜索；会把检索词发给平台，核心据此在连接前说明。 */
    search?: true;
    /** 能用在公司文档助手里：打开、修改、处理评论。没有这一项的只能同步和读取。 */
    editing?: true;
  } | null;
  messages: {
    receive: "poll" | "push";
    /** 定时收取隔多少秒：正在看收件箱时，和平时。 */
    pollSeconds: { active: number; idle: number };
    /** 能以本人名义发送；notice 写在发送确认框里，例如“发出后不能从 Mcode 撤回”。 */
    send: { notice: ConnectorText } | null;
    /** 能向可以单聊的机器人提问。 */
    agents: boolean;
  } | null;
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
  /** 只验证过一部分时，写清楚哪些走通了、哪些没有；这时 verified 为 false。只有内置连接器写。 */
  verifiedNote?: ConnectorText;
  grants: ConnectorGrant[];
  /** 登录和授权只打开这些域名（含子域名）的 https 页面。 */
  loginHosts: string[];
  /**
   * 桌面版可以把官方登录页直接显示在登录窗口里，和公司网址共用一份登录。
   * 只给内置的连接器：插件的 loginHosts 是它自己写的，它的登录链接只用系统浏览器打开。
   */
  signInInApp?: true;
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
  /** 没有消息能力，或没有勾选过收消息时为 null。 */
  messages: ConnectorMessagesState | null;
}

/** 收消息和同步文档互不影响，各有各的状态。 */
export interface ConnectorMessagesState {
  /** live：实时推送；polling：定时收取；stopped：停用、没登录或出错。 */
  receiving: "live" | "polling" | "stopped";
  /** 上次完整收取的时间。 */
  checkedAt: number | null;
  issue: ConnectorIssue | null;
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
      /** 系统浏览器已经自己接着打开了这一页，没看到时才需要再点。 */
      continued?: true;
    }
  | { kind: "form"; title: ConnectorText; description: ConnectorText; fields: ConnectorFormField[] }
  /** 继续之前要用户同意的事，例如从官方源下载命令行工具。 */
  | { kind: "confirm"; title: ConnectorText; description: ConnectorText; action: ConnectorText }
  /** ratio 是 0 到 1；不知道时为 null。 */
  | { kind: "working"; progress?: { text: ConnectorText; ratio: number | null } }
  | {
      kind: "succeeded";
      accountId: string;
      missingGrants: string[];
      /** 有一项没授权成的原因，例如那一步选了另一个组织。 */
      issue: ConnectorIssue | null;
      /** 平台写给用户的说明，按纯文本显示。 */
      note: string | null;
      /** 平台没有说登录的是谁，核对不了是不是原来的账号，或几步授权是不是同一个人：提醒用户确认。 */
      unverified: boolean;
      /** 第一次连接自动选了来源时才有。 */
      sources?: ConnectorInitialSources;
    }
  | { kind: "failed"; issue: ConnectorIssue };

/** 第一次连接自动选来源的结果。 */
export interface ConnectorInitialSources {
  /** 已经加上、正在同步的个数。 */
  added: number;
  /** 看得到、但没有选的个数：到了上限，或另一个账号已经在同步。more 为 true 时实际更多。 */
  left: number;
  more: boolean;
  /** 没列完，或没有全部加上的原因。 */
  issue: ConnectorIssue | null;
}

export interface ConnectorLogin {
  id: string;
  connectorId: string;
  /** 重新登录或补授权的账号；第一次连接始终为 null，连上的是哪个看 step.accountId。 */
  accountId: string | null;
  grants: string[];
  step: ConnectorLoginStep;
  /** 已经有授权存下来：这时取消只是不做剩下的几项。 */
  connected?: true;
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
  | { loginId: string; kind: "form"; values: Record<string, string> }
  | { loginId: string; kind: "confirm" };
