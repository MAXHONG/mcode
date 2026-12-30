import type { ConnectorText } from "./signIn.js";

/** 读文档、收消息、以本人名义发消息。让 AI 修改文档和处理评论，插件这一版还不支持。 */
export type ConnectorFeature = "documents" | "messages" | "send";

/**
 * plugin.json 里 connectors 的一项。JSON 里用不了类型；想让编辑器提示，可以先在 .ts 里写成
 * `{ … } satisfies ConnectorManifest` 再生成 JSON。取值不合格时检查命令会逐项指出来。
 */
export interface ConnectorManifest {
  /** 小写字母、数字和 . _ -，发布以后不要改：用户的账号记的是它。 */
  id: string;
  /** 协议版本，现在写 "^1.0.0"。 */
  engines: { connector: string };
  /** 打包好的程序，插件目录里的相对路径，例如 "dist/connector.mjs"。 */
  main: string;
  /**
   * 会连接的域名，1 到 32 个，例如 "api.example.com"、"*.example.com"。地址由用户填写、事先不知道时写
   * "*"。只给用户看，不会用来限制联网；以后多写一个，用户要重新允许。
   */
  hosts: string[];
  descriptor: ConnectorManifestDescriptor;
}

/** 连接前的说明卡。每段文字都要有中文和英文，标题最多 60 字，其余最多 300 字，都不能换行。 */
export interface ConnectorManifestDescriptor {
  /** 平台的名称。 */
  title: ConnectorText;
  capabilities: ConnectorManifestCapabilities;
  /** 用谁的身份读取：本人、机器人，还是应用。 */
  identity: "user" | "bot" | "app";
  /** 谁来批准，例如“本人登录后同意；企业管理员可以关闭”。 */
  approval: ConnectorText;
  /** 做不到的事，例如“平台不主动通知变化”。 */
  limits: ConnectorText;
  /**
   * 连接前要知道的事，最多 10 条。多久检查一次、检索词会不会发给平台，由 Mcode 按下面的声明自动加上，
   * 不要再写。
   */
  notices: ConnectorText[];
  /** 可以单独授权的项目，1 到 20 个。声明了的每项能力都至少要有一个 feature 对得上的，反过来也一样。 */
  grants: ConnectorManifestGrant[];
  /** 登录时要打开的网页的完整域名，例如 "login.example.com"，会包括它的子域名。不开网页就写空数组。 */
  loginHosts: string[];
  /** 后台隔多少分钟重新列一次目录，5 到 1440；不写按 60。 */
  syncIntervalMinutes?: number;
}

/** 没有的能力写 null 或者不写。写了的就要实现；实现了没有写的，Mcode 不会调用。 */
export interface ConnectorManifestCapabilities {
  documents?: {
    /** complete：能列出看得到的全部文档；search：只能搜索，少了什么看不出来。 */
    listing: "complete" | "search";
    /** poll：定时重新列一遍；push：平台会通知变化。 */
    changes: "poll" | "push";
    /**
     * 实现了 documents.search 时写 true：提问时会把检索词发给平台自己的搜索。不支持就不要写这一项。
     * 以后的版本加上它，用户要重新允许。
     */
    search?: true;
  } | null;
  messages?: {
    /** poll：定时收取；push：实现了 messages.watch，有新消息时平台会提醒，同时也还会定时收取。 */
    receive: "poll" | "push";
    /** 隔多少秒收一次。active：正在看收件箱时，10 到 3600；idle：平时，60 到 86400，不能比 active 短。 */
    pollSeconds: { active: number; idle: number };
    /** 能以本人名义发送；notice 写在发送确认框里，例如“发出后不能从 Mcode 撤回”。只收不发写 null。 */
    send: { notice: ConnectorText } | null;
  } | null;
}

export interface ConnectorManifestGrant {
  /** 登录时原样传给 signIn。字母、数字和 . _ : / -，最多 100 个字。 */
  id: string;
  title: ConnectorText;
  description: ConnectorText;
  /** 属于哪一项能力。messages 是读消息，send 是以本人名义发送，要分开写。 */
  feature: ConnectorFeature;
  /** 用这项能力时必须有；false 表示不授权也能用，只是少一部分内容。 */
  required: boolean;
}
