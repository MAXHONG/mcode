import { ConnectorError, type ConnectorGrantState } from "@mcode/shared";
import { FeishuApiError } from "./apiErrors.js";
import { requestData, type ApiRequest, type ApiTarget } from "./apiRequest.js";
import { grantState, missingScopes, type GrantId } from "./scopes.js";

/**
 * 登录后每一项授权拿到了没有。只认平台返回的权限；缺的是用户没勾选，还是在等管理员审核，
 * 要另外问：判断成“等审核”时界面不再让用户重新申请，所以拿不准时一律算没有授权。
 */
export async function readGrantStates(
  target: ApiTarget,
  grants: readonly GrantId[],
  authorization: { scopes: readonly string[]; message: string | null },
  signal: AbortSignal,
): Promise<ConnectorGrantState[]> {
  const { scopes, message } = authorization;
  const states: ConnectorGrantState[] = [];
  for (const id of grants) {
    const missing = missingScopes(id, scopes);
    const waiting = missing.length > 0 && (await allWaiting(target, missing, message, signal));
    const state = waiting ? "pending-review" : missing.length > 0 ? "missing" : "granted";
    states.push(grantState(id, state));
  }
  return states;
}

/** 平台只在有权限没给全时附上说明；没有说明就不是在等审核。 */
async function allWaiting(
  target: ApiTarget,
  missing: readonly string[],
  message: string | null,
  signal: AbortSignal,
): Promise<boolean> {
  if (message === null) return false;
  for (const scope of missing) {
    if (saysInReview(message, scope)) continue;
    if (!(await appLacks(target, scope, signal))) return false;
  }
  return true;
}

/** 说明里有一行提到审核，并且点了这个权限的名。 */
function saysInReview(message: string, scope: string): boolean {
  return message.split("\n").some((line) => {
    if (!/审核|审批|review|approv/iu.test(line)) return false;
    const names = line.match(/[\w:.-]+/gu) ?? [];
    return names.some((name) => name.replace(/[:.-]+$/u, "") === scope);
  });
}

/** 应用自己还没有这项权限；用户没勾选时平台报的是另一个错误码。 */
async function appLacks(target: ApiTarget, scope: string, signal: AbortSignal): Promise<boolean> {
  const probe = PROBES[scope];
  if (!probe) return false;
  try {
    await requestData(target, probe, signal);
    return false;
  } catch (error) {
    if (signal.aborted || !(error instanceof ConnectorError)) throw error;
    return error instanceof FeishuApiError && error.platformCode === APP_LACKS_SCOPE;
  }
}

const APP_LACKS_SCOPE = 99991672;

/**
 * 只用来看权限错误；平台先核对权限再找内容，所以 id 随便写一个。发送和修改的权限多半没有不带副作用的
 * 办法去试，按会话类型区分的两项消息权限也问不出来，它们只看平台的说明。
 */
const PROBES: Readonly<Record<string, ApiRequest>> = {
  "wiki:space:retrieve": { route: "wiki-spaces", path: "/wiki/v2/spaces?page_size=1" },
  "wiki:node:retrieve": { route: "wiki-children", path: "/wiki/v2/spaces/0/nodes" },
  "wiki:node:read": { route: "wiki-node", path: "/wiki/v2/spaces/get_node?token=probe" },
  "space:document:retrieve": { route: "drive-children", path: "/drive/v1/files?page_size=1" },
  "drive:drive.metadata:readonly": {
    route: "drive-root",
    path: "/drive/explorer/v2/root_folder/meta",
  },
  "drive:file:download": { route: "file-download", path: "/drive/v1/files/probe/download" },
  "docx:document:readonly": { route: "docx-blocks", path: "/docx/v1/documents/probe/blocks" },
  "sheets:spreadsheet:readonly": {
    route: "sheet-list",
    path: "/sheets/v3/spreadsheets/probe/sheets/query",
  },
  "bitable:app:readonly": { route: "bitable-app", path: "/bitable/v1/apps/probe" },
  "sheets:spreadsheet": {
    route: "sheet-dropdowns",
    path: "/sheets/v2/spreadsheets/probe/dataValidation?range=probe!A1:A1&dataValidationType=list",
  },
  "docs:document.comment:read": {
    route: "comment-replies",
    path: "/drive/v1/files/probe/comments/0/replies?file_type=docx",
  },
  "im:chat:read": { route: "chat-list", path: "/im/v1/chats?page_size=1" },
  "im:message:readonly": { route: "message-get", path: "/im/v1/messages/probe" },
  "search:message": {
    route: "message-search",
    method: "POST",
    path: "/im/v1/messages/search?page_size=1",
    body: { query: "probe" },
  },
};
