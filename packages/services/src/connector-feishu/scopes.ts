import type { ConnectorGrantState } from "@mcode/shared";

export const GRANT_IDS = ["documents", "messages", "send"] as const;
export type GrantId = (typeof GRANT_IDS)[number];

/** 没有它平台不给刷新令牌，两小时后就要重新登录。 */
export const OFFLINE_SCOPE = "offline_access";

export const SEARCH_SCOPE = "search:docs:read";
export const PERMISSION_CHECK_SCOPE = "docs:permission.member:auth";
export const USER_NAME_SCOPE = "contact:user.basic_profile:readonly";
export const MUTE_SCOPE = "im:chat.user_setting:read";

interface GrantScopes {
  /** 缺任何一项都会有一类内容读不到，或者根本不能用。 */
  required: readonly string[];
  optional: readonly string[];
}

const SCOPES: Record<GrantId, GrantScopes> = {
  documents: {
    required: [
      "wiki:space:retrieve",
      "wiki:node:retrieve",
      "wiki:node:read",
      "space:document:retrieve",
      "drive:drive.metadata:readonly",
      "drive:file:download",
      "docx:document:readonly",
      "sheets:spreadsheet:readonly",
      "bitable:app:readonly",
    ],
    optional: [SEARCH_SCOPE, PERMISSION_CHECK_SCOPE, USER_NAME_SCOPE],
  },
  messages: {
    required: [
      "im:chat:read",
      "im:message:readonly",
      "im:message.p2p_msg:get_as_user",
      "im:message.group_msg:get_as_user",
      "search:message",
    ],
    optional: [MUTE_SCOPE, USER_NAME_SCOPE],
  },
  // 平台要求两个都有；后一个在有些企业要管理员审核。
  send: { required: ["im:message", "im:message.send_as_user"], optional: [] },
};

export function isGrantId(id: string): id is GrantId {
  return (GRANT_IDS as readonly string[]).includes(id);
}

/** 创建应用、补权限和本人授权用同一组：只有用户勾选的几项。 */
export function requestedScopes(grants: readonly GrantId[]): string[] {
  const scopes = grants.flatMap((id) => [...SCOPES[id].required, ...SCOPES[id].optional]);
  return [...new Set([OFFLINE_SCOPE, ...scopes])];
}

export function missingScopes(grant: GrantId, granted: readonly string[]): string[] {
  return SCOPES[grant].required.filter((scope) => !granted.includes(scope));
}

/** 这些权限属于哪几项授权，不管全不全。 */
export function grantsIn(granted: readonly string[]): GrantId[] {
  return GRANT_IDS.filter((id) => SCOPES[id].required.some((scope) => granted.includes(scope)));
}

export function grantState(id: GrantId, state: ConnectorGrantState["state"]): ConnectorGrantState {
  return { id, state };
}
