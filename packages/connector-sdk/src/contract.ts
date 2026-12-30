import type { InitializeParams } from "@mcode/shared/connector-protocol";
import type { ConnectorDocuments } from "./documents.js";
import type { ConnectorMessages } from "./messages.js";
import type {
  ConnectorGrantState,
  ConnectorPrompter,
  ConnectorSecrets,
  ConnectorSignInRequest,
  ConnectorSignInResult,
} from "./signIn.js";

export type * from "./documents.js";
export type * from "./manifest.js";
export type * from "./messages.js";
export type * from "./signIn.js";

/**
 * 写一个连接器要实现的接口，和 Mcode 内置的钉钉、飞书用的是同一个形状。
 * 协议、分页、取消、加锁和临时文件由辅助库处理，这里只写怎么和平台说话。
 *
 * - 失败只抛 ConnectorError；其他异常一律当作连接器自己出错；
 * - 令牌只放在 secrets 里，不写日志、不写文件；
 * - 平台返回的内容不可信，缺字段或类型不对时抛 platform-changed，不要猜。
 */
export interface ConnectorDefinition {
  /** 一次登录从头到尾，重新登录和补授权也走这里。用户取消或超时时 context.signal 会中止。 */
  signIn(
    request: ConnectorSignInRequest,
    prompter: ConnectorPrompter,
    context: ConnectorContext,
  ): Promise<ConnectorSignInResult>;
  /** 只建立对象，不联网；第一次用到时才连接。 */
  open(context: ConnectorSessionContext): ConnectorSession;
}

export interface ConnectorLogger {
  /**
   * event 只能用小写字母、数字和短横线；fields 只能放数字、布尔和同样格式的短码。
   * 不合格的字段会被去掉。不要放标题、人名、网址和令牌。
   */
  info(event: string, fields?: ConnectorLogFields): void;
  warn(event: string, fields?: ConnectorLogFields): void;
}

export type ConnectorLogFields = Record<string, string | number | boolean>;

export interface ConnectorContext extends Pick<InitializeParams, "appVersion" | "directory"> {
  /** 和全局 fetch 一样，但会计入用户看到的本月次数，并在账号断开时中止。请求都用它发。 */
  fetch: typeof fetch;
  logger: ConnectorLogger;
  /** 登录结束或账号断开时中止。 */
  signal: AbortSignal;
}

export interface ConnectorSessionContext extends ConnectorContext {
  secrets: ConnectorSecretStore;
  /** 使用中发现某项授权失效或恢复时报告，界面据此提示补授权。 */
  reportGrants(states: readonly ConnectorGrantState[]): void;
}

export interface ConnectorSecretStore {
  read(): Promise<ConnectorSecrets>;
  /**
   * 跨进程互斥地修改：change 拿到锁内的最新值，返回的值先落盘再交还给调用方。
   * 换新令牌必须放在 change 里，并先检查别的进程是不是已经换过。60 秒内要完成。
   * change 里的请求用 context.signal，不用单次调用的 signal：中途取消会丢掉已经换发的新令牌。
   */
  update(
    change: (current: ConnectorSecrets) => ConnectorSecrets | Promise<ConnectorSecrets>,
  ): Promise<ConnectorSecrets>;
}

export interface ConnectorSession {
  readonly documents: ConnectorDocuments | null;
  readonly messages?: ConnectorMessages;
  /** 在平台撤销授权。不提供或返回 false 时，界面会告诉用户去平台自己撤销。 */
  revoke?(): Promise<boolean>;
  /** 账号断开或 Mcode 退出时调用，要在 1 秒内做完。 */
  close?(): Promise<void>;
}
