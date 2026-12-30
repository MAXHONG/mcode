import type { DocumentMethods } from "./documents.js";
import type { MessageMethods } from "./messages.js";
import type { PromptMethods, SecretMethods, SignInMethods, WireGrantState } from "./signIn.js";

export type * from "./documents.js";
export type * from "./messages.js";
export type * from "./signIn.js";
export type * from "./wire.js";

/**
 * 第三方连接器和 Mcode 之间的协议，版本 1。标准输入输出，一行一个 JSON，JSON-RPC 2.0。
 * 规则见 docs/connectors/2026-12-23-connector-plugins-spec.md 第 4 节。
 *
 * 两个方向的方法和内置驱动（packages/services/src/connectors/driver.ts）一一对应。这里的类型同时给
 * connector-sdk 和 Mcode 使用，不引用仓库里的其他代码，开发者可以单独拿走。
 */
export const CONNECTOR_PROTOCOL_VERSION = 1;

export interface ConnectorProtocolLimits {
  maxLineBytes: 8388608;
  maxPageItems: 200;
  maxFileBytes: 104857600;
}

export interface InitializeParams {
  protocolVersion: number;
  connectorId: string;
  appVersion: string;
  /** sign-in：临时进程，只处理一次 signIn；account：为一个账号长期运行。 */
  mode: "sign-in" | "account";
  /** 私有目录的绝对路径。登录成功后目录会改名，不能记绝对路径。 */
  directory: string;
}

/** Mcode 调连接器。没有声明的能力不会被调用，可以不实现。 */
export interface HostToConnector extends SignInMethods, DocumentMethods, MessageMethods {
  initialize(params: InitializeParams): { protocolVersion: number };
  ping(params: Record<string, never>): Record<string, never>;
  /** 收到后做完手头的事尽快退出；1.5 秒后会被强制结束。 */
  shutdown(params: Record<string, never>): Record<string, never>;
}

/** 连接器调 Mcode。 */
export type ConnectorToHost = PromptMethods & SecretMethods;

/** 没有回应的通知。 */
export interface ConnectorNotifications {
  "grants/report": { states: WireGrantState[] };
  "messages/activity": Record<string, never>;
  "messages/state": { state: "live" | "reconnecting" };
  /** 又发了几次平台请求，计入本月次数。 */
  "usage/count": { calls: number };
  /** event 只能是小写字母、数字和短横线；fields 只能是数字、布尔和同样格式的短码。 */
  log: {
    level: "info" | "warn";
    event: string;
    fields?: Record<string, string | number | boolean>;
  };
}

/** 双方都可以发：不再需要某个请求的结果。对方应尽快停下并返回错误。 */
export interface CancelNotification {
  "$/cancel": { id: number | string };
}
