import type { ConnectorError } from "@mcode/shared";
import type { RemoteUnreadableReason } from "#src/connectors/messages.js";
import { FeishuApiError, isLocalFailure } from "./apiErrors.js";

/** 只影响这一条消息或这一个会话，其余照常。 */
export function isItemFailure(error: unknown): error is ConnectorError {
  return isLocalFailure(error) && error.code !== "permission-missing";
}

const UNREADABLE: ReadonlyMap<number, RemoteUnreadableReason> = new Map([
  // 官方文档写着要先把应用的机器人加进群，对本人身份是否也要求，平台说法不一。
  [230002, "needs-app"],
  [231203, "restricted"],
  [230013, "no-access"],
  [230027, "no-access"],
  [230050, "no-access"],
  [230073, "no-access"],
  [232011, "no-access"],
]);

/** 这个会话的消息读不到的原因；其他失败为 null。 */
export function unreadableReason(error: unknown): RemoteUnreadableReason | null {
  // 缺授权和看不到这个会话用的是同一个错误码，前者不能当成会话的问题。
  if (!(error instanceof FeishuApiError) || error.code === "permission-missing") return null;
  return UNREADABLE.get(error.platformCode) ?? null;
}

const RECALLED: ReadonlySet<number> = new Set([230011, 230110]);

export function isRecalled(error: unknown): boolean {
  return error instanceof FeishuApiError && RECALLED.has(error.platformCode);
}

const INVALID_MESSAGE = 230001;

/** 平台不认识这条消息的编号。 */
export function isUnknownMessage(error: unknown): boolean {
  return error instanceof FeishuApiError && error.platformCode === INVALID_MESSAGE;
}
