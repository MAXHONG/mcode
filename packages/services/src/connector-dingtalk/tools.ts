/**
 * 允许调用的只读工具。钉钉没有只读授权，同一个令牌也能删文档、改权限、转让所有者，
 * 所以只有列在这里和 WRITE_TOOLS 里的名字才可能发出去。
 */
export const READ_ONLY_TOOLS = {
  doc: [
    "list_nodes",
    "get_document_info",
    "get_document_content",
    "download_file",
    "search_documents",
    "list_doc_versions",
  ],
  wiki: ["list_wikiSpaces", "get_wikiSpace"],
  sheet: [
    "get_all_sheets",
    "get_sheet",
    "get_sheet_revision",
    "get_sheet_changeset",
    "get_range_as_csv",
    "get_cell_infos",
    "get_dropdown_lists",
    "get_filter",
    "get_filter_views",
    "list_float_images",
  ],
  aitable: [
    "get_tables",
    "get_fields",
    "get_views",
    "query_records",
    "query_user_roles",
    "get_record_write_result",
    "list_comments",
  ],
  "doc-comment": ["list_comments", "list_sheet_comments", "list_replies", "batch_query_comments"],
  contact: ["get_current_user_profile"],
} as const;

/**
 * 允许发出的写请求，只能经 ToolCaller.write 发出。整篇覆盖（update_document）、改权限、删整份文档和
 * 工作表都不在里面，所以做不出来。
 */
const WRITE_TOOLS = {
  doc: [
    "update_document_block",
    "insert_document_block",
    "delete_document_block",
    "save_doc_version",
    "revert_doc_version",
  ],
  sheet: [
    "batch_update",
    "append_rows",
    "insert_dimension",
    "delete_dimension",
    "sort_range",
    "create_filter_view",
    "delete_filter_view",
  ],
  aitable: [
    "update_records",
    "create_records",
    "delete_records",
    "create_view",
    "delete_view",
    "reply_comment",
    "delete_comment",
  ],
  "doc-comment": ["reply_comment", "resolve_comment", "restore_comment", "delete_comment"],
} as const;

export type DingtalkService = keyof typeof READ_ONLY_TOOLS;
export type DingtalkTool<S extends DingtalkService> = (typeof READ_ONLY_TOOLS)[S][number];
export type WriteService = keyof typeof WRITE_TOOLS;
export type DingtalkWriteTool<S extends WriteService> = (typeof WRITE_TOOLS)[S][number];

export const COMMENTS_SERVICE = "doc-comment";

/** 用户可以单独授权的服务。通讯录只在登录时顺便确认身份，不单独申请。 */
export const GRANT_SERVICES = ["doc", "wiki", "sheet", "aitable", COMMENTS_SERVICE] as const;
export type GrantService = (typeof GRANT_SERVICES)[number];

export function isGrantService(value: string): value is GrantService {
  return (GRANT_SERVICES as readonly string[]).includes(value);
}

/** 类型已经限制了名字；这里再查一次，动态拼出来的名字也发不出去。 */
export function isReadOnlyTool(service: DingtalkService, tool: string): boolean {
  return (READ_ONLY_TOOLS[service] as readonly string[]).includes(tool);
}

/** 批量更新能带进来的子操作里，只用写格子这一种。 */
const BATCH_OPERATION = "set_cell_range";

/**
 * 发出之前最后核对一次：名字在写入名单里，并且没有带上会扩大影响的参数。
 * - 排序必须写明有没有表头：不写的话，平台会把表头一起排；
 * - 批量更新必须整批成功或整批不做，不然说不清写到了哪一格。
 */
export function isAllowedWrite(
  service: DingtalkService,
  tool: string,
  args: Readonly<Record<string, unknown>>,
): boolean {
  const names: readonly string[] =
    service in WRITE_TOOLS ? WRITE_TOOLS[service as WriteService] : [];
  if (!names.includes(tool)) return false;
  if (tool === "sort_range") return typeof args.hasHeader === "boolean";
  if (tool === "batch_update") {
    const { operations, operationsJson, continueOnError } = args;
    return continueOnError === false && operations === undefined && onlyWritesCells(operationsJson);
  }
  return true;
}

function onlyWritesCells(operationsJson: unknown): boolean {
  if (typeof operationsJson !== "string") return false;
  const operations: unknown = JSON.parse(operationsJson);
  return (
    Array.isArray(operations) &&
    operations.every((operation) => operation.toolName === BATCH_OPERATION)
  );
}

export function serviceUrl(origin: string, service: DingtalkService): string {
  return `${origin}/oauth/server/${service}`;
}
