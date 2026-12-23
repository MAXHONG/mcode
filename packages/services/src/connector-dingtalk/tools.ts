/**
 * 允许调用的工具，全部只读。钉钉没有只读授权，同一个令牌也能删文档、改权限、转让所有者，
 * 所以只有列在这里的名字才可能发出去。
 */
export const READ_ONLY_TOOLS = {
  doc: [
    "list_nodes",
    "get_document_info",
    "get_document_content",
    "download_file",
    "search_documents",
  ],
  wiki: ["list_wikiSpaces", "get_wikiSpace"],
  sheet: ["get_all_sheets", "get_sheet", "get_sheet_revision", "get_range_as_csv"],
  aitable: ["get_tables", "query_records", "query_user_roles"],
  contact: ["get_current_user_profile"],
} as const;

export type DingtalkService = keyof typeof READ_ONLY_TOOLS;
export type DingtalkTool<S extends DingtalkService> = (typeof READ_ONLY_TOOLS)[S][number];

/** 用户可以单独授权的服务。通讯录只在登录时顺便确认身份，不单独申请。 */
export const GRANT_SERVICES = ["doc", "wiki", "sheet", "aitable"] as const;
export type GrantService = (typeof GRANT_SERVICES)[number];

export function isGrantService(value: string): value is GrantService {
  return (GRANT_SERVICES as readonly string[]).includes(value);
}

/** 类型已经限制了名字；这里再查一次，动态拼出来的名字也发不出去。 */
export function isReadOnlyTool(service: DingtalkService, tool: string): boolean {
  return (READ_ONLY_TOOLS[service] as readonly string[]).includes(tool);
}

export function serviceUrl(origin: string, service: DingtalkService): string {
  return `${origin}/oauth/server/${service}`;
}
