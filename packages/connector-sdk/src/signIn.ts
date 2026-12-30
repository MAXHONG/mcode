import type { WireGrantState, WireSecrets, WireText } from "@mcode/shared/connector-protocol";
import type { ConnectorIssueCode } from "@mcode/shared/connectors";

export type ConnectorText = WireText;
export type ConnectorSecrets = WireSecrets;
export type ConnectorGrantState = WireGrantState;

export interface ConnectorSignInRequest {
  /** 这次要申请的授权，是 plugin.json 里 grants 的 id。 */
  grants: readonly string[];
  /** 重新登录或补授权时是现有凭证，第一次连接时为 null。 */
  current: ConnectorSecrets | null;
}

export interface ConnectorSignInResult {
  identity: {
    /** 在这个平台上唯一且稳定的本人标识（含组织）；平台不提供时为 null。Mcode 只保存它的摘要。 */
    key: string | null;
    name: string | null;
    organization: string | null;
  };
  grants: ConnectorGrantState[];
  /** 按顶层键合并进已有凭证；没有出现的键保持不变。 */
  secrets: ConnectorSecrets;
  /** 给用户的说明，例如“部分权限等管理员审核”；按纯文本显示。 */
  note: string | null;
  /** 登录成了、但有一项授权没成时的原因；整次都没成就直接抛 ConnectorError。 */
  issue?: { code: ConnectorIssueCode; detail?: string; traceId?: string };
  /**
   * 分几步授权、又没有办法核对是不是同一个人时写 true，Mcode 会提醒用户自己确认。写 false 和不写一样：
   * 重新登录时 identity.key 为 null，Mcode 照样会提醒。
   */
  unverified?: boolean;
}

/** 登录过程中让用户做的事，每次调用都会替换界面上的上一步。都要 await。 */
export interface ConnectorPrompter {
  /** 显示二维码和链接后就返回，由连接器自己轮询结果。url 的域名要在 loginHosts 里。 */
  scan(step: {
    title: ConnectorText;
    description: ConnectorText;
    url: string;
    userCode: string | null;
    /** 毫秒时间戳。 */
    expiresAt: number;
  }): Promise<void>;
  /** 准备接收浏览器跳回来的地址；state 由 Mcode 生成和核对。 */
  prepareCallback(): Promise<{ redirectUri: string; state: string }>;
  /** 显示登录链接并等浏览器跳回来。url 必须带上 prepareCallback 给出的两个值。 */
  browser(step: {
    title: ConnectorText;
    description: ConnectorText;
    url: string;
  }): Promise<{ code: string }>;
  /** 让用户填表。必填的已经检查过不为空，首尾空白已经去掉。 */
  form(step: {
    title: ConnectorText;
    description: ConnectorText;
    /** 再问一次时，写上一次填的内容哪里不对。用户填过的内容还在，密码要重新填。 */
    problem?: ConnectorText;
    fields: ConnectorFormField[];
  }): Promise<Record<string, string>>;
  /** 继续之前要用户同意的事；用户同意后返回，取消时抛错。 */
  confirm(step: {
    title: ConnectorText;
    description: ConnectorText;
    /** 按钮上的字。 */
    action: ConnectorText;
  }): Promise<void>;
  /** 用户这边已经做完，正在和平台确认。 */
  working(): Promise<void>;
}

export interface ConnectorFormField {
  key: string;
  title: ConnectorText;
  /** 密码、密钥：输入时不显示。 */
  secret: boolean;
  required: boolean;
}
