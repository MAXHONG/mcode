import type { ConnectorGrantState } from "@mcode/shared";

export const DOCUMENTS_GRANT = "documents";

/** 没有它平台不给刷新令牌，两小时后就要重新登录。 */
const OFFLINE_SCOPE = "offline_access";

/** 缺任何一项都会有一类内容读不到，因此都算必须。 */
const REQUIRED_SCOPES = [
  "wiki:space:retrieve",
  "wiki:node:retrieve",
  "wiki:node:read",
  "space:document:retrieve",
  "drive:drive.metadata:readonly",
  "drive:file:download",
  "docx:document:readonly",
  "sheets:spreadsheet:readonly",
  "bitable:app:readonly",
] as const;

export type RequiredScope = (typeof REQUIRED_SCOPES)[number];

export const SEARCH_SCOPE = "search:docs:read";
export const PERMISSION_CHECK_SCOPE = "docs:permission.member:auth";
export const USER_NAME_SCOPE = "contact:user.basic_profile:readonly";

/** 创建应用和本人授权用同一组；没有任何消息权限。 */
export const REQUESTED_SCOPES: readonly string[] = [
  OFFLINE_SCOPE,
  ...REQUIRED_SCOPES,
  SEARCH_SCOPE,
  PERMISSION_CHECK_SCOPE,
  USER_NAME_SCOPE,
];

export function missingRequiredScopes(granted: readonly string[]): RequiredScope[] {
  return REQUIRED_SCOPES.filter((scope) => !granted.includes(scope));
}

export function documentsGrant(state: ConnectorGrantState["state"]): ConnectorGrantState {
  return { id: DOCUMENTS_GRANT, state };
}
