/** 登录：每一步要用户做什么、最后的结果，和界面一次读到的概况。 */

import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorIssue,
  ConnectorText,
} from "./contract.js";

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
  | {
      kind: "form";
      title: ConnectorText;
      description: ConnectorText;
      /** 上一次填的内容哪里不对。 */
      problem?: ConnectorText;
      fields: ConnectorFormField[];
    }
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
  /** connectors 里现在不能登录、也不运行的：插件停用了、等用户允许，或已经卸载但账号还在。 */
  unavailable?: string[];
  /** 不在 connectors 里、资料库里可能还有文档的。installed 为 false：带来它的插件已经卸载。 */
  former?: Array<{ id: string; title: ConnectorText; installed: boolean }>;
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
