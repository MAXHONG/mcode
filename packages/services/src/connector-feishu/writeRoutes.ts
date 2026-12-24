import { ConnectorError } from "@mcode/shared";
import type { HttpRequest } from "./apiRequest.js";
import type { GrantId } from "./scopes.js";

interface WriteRoute {
  method: "POST" | "PATCH" | "PUT" | "DELETE";
  /** 冒号开头的几段由 ids 填。 */
  path: string;
  scope: string;
  grant: Extract<GrantId, "edit" | "comments">;
  /** 平台限得紧的几个接口，合在一起排队。 */
  pace?: keyof typeof PACES;
  /**
   * 官方的两处资料对要哪一项权限说法不一：平台说缺权限、缺的又不是 scope，就当成没有开放给应用，补授权没有用。
   */
  disputed?: true;
}

/** 两次发出之间至少隔多少毫秒。新版文档每个应用、每一篇都是每秒 3 次；筛选视图每分钟 100 次。 */
export const PACES = { docx: 350, "filter-view": 650 } as const;

const DOCX = "/docx/v1/documents/:document/blocks";
const SHEET = "/sheets/v2/spreadsheets/:document";
const FILTER_VIEWS = "/sheets/v3/spreadsheets/:document/sheets/:sheet/filter_views";
const TABLE = "/bitable/v1/apps/:document/tables/:table";
const FILE = "/drive/v1/files/:document";

/**
 * 会改平台上内容的请求，全部在这里；不在名单上的发不出去。改权限、覆盖整篇、删除整份文档和 @ 别人
 * 都没有，也不能加。
 */
const WRITES = {
  "docx-update": {
    method: "PATCH",
    path: `${DOCX}/batch_update`,
    scope: "docx:document:write_only",
    grant: "edit",
    pace: "docx",
  },
  "docx-insert": {
    method: "POST",
    path: `${DOCX}/:block/children`,
    scope: "docx:document:write_only",
    grant: "edit",
    pace: "docx",
  },
  "docx-delete": {
    method: "DELETE",
    path: `${DOCX}/:block/children/batch_delete`,
    // 官方命令行用它删，接口说明页却只列了能管理全部文档的 docx:document；那一项太大，不申请。
    scope: "docx:document:write_only",
    grant: "edit",
    pace: "docx",
    disputed: true,
  },
  "sheet-values": {
    method: "POST",
    path: `${SHEET}/values_batch_update`,
    scope: "sheets:spreadsheet",
    grant: "edit",
  },
  "sheet-append": {
    method: "POST",
    path: `${SHEET}/values_append`,
    scope: "sheets:spreadsheet",
    grant: "edit",
  },
  "sheet-prepend": {
    method: "POST",
    path: `${SHEET}/values_prepend`,
    scope: "sheets:spreadsheet",
    grant: "edit",
  },
  "sheet-style": {
    method: "PUT",
    path: `${SHEET}/styles_batch_update`,
    scope: "sheets:spreadsheet",
    grant: "edit",
  },
  "sheet-delete-rows": {
    method: "DELETE",
    path: `${SHEET}/dimension_range`,
    scope: "sheets:spreadsheet",
    grant: "edit",
  },
  "filter-view-create": {
    method: "POST",
    path: FILTER_VIEWS,
    scope: "sheets:spreadsheet",
    grant: "edit",
    pace: "filter-view",
  },
  "filter-view-condition": {
    method: "POST",
    path: `${FILTER_VIEWS}/:view/conditions`,
    scope: "sheets:spreadsheet",
    grant: "edit",
    pace: "filter-view",
  },
  "filter-view-delete": {
    method: "DELETE",
    path: `${FILTER_VIEWS}/:view`,
    scope: "sheets:spreadsheet",
    grant: "edit",
    pace: "filter-view",
  },
  "records-create": {
    method: "POST",
    path: `${TABLE}/records/batch_create`,
    scope: "base:record:create",
    grant: "edit",
  },
  "records-update": {
    method: "POST",
    path: `${TABLE}/records/batch_update`,
    scope: "base:record:update",
    grant: "edit",
  },
  "records-delete": {
    method: "POST",
    path: `${TABLE}/records/batch_delete`,
    scope: "base:record:delete",
    grant: "edit",
  },
  "view-create": {
    method: "POST",
    path: `${TABLE}/views`,
    scope: "base:view:write_only",
    grant: "edit",
  },
  "view-update": {
    method: "PATCH",
    path: `${TABLE}/views/:view`,
    scope: "base:view:write_only",
    grant: "edit",
  },
  "view-delete": {
    method: "DELETE",
    path: `${TABLE}/views/:view`,
    scope: "base:view:write_only",
    grant: "edit",
  },
  "comment-reply": {
    method: "POST",
    path: `${FILE}/comments/:comment/replies`,
    scope: "docs:document.comment:create",
    grant: "comments",
  },
  "comment-resolve": {
    method: "PATCH",
    path: `${FILE}/comments/:comment`,
    scope: "docs:document.comment:update",
    grant: "comments",
  },
  "reply-delete": {
    method: "DELETE",
    path: `${FILE}/comments/:comment/replies/:reply`,
    scope: "docs:document.comment:delete",
    grant: "comments",
  },
  "version-save": {
    method: "POST",
    path: `${FILE}/versions`,
    scope: "drive:drive:version",
    grant: "edit",
  },
} as const satisfies Record<string, WriteRoute>;

export type WriteName = keyof typeof WRITES;

export function writeRoute(name: WriteName): WriteRoute {
  return WRITES[name];
}

/** 一次写请求的内容；ids 里的 document 由出口补上。 */
export interface WriteContent {
  ids?: Readonly<Record<string, string>>;
  query?: HttpRequest["query"];
  body?: unknown;
}

export function writeRequest(name: WriteName, document: string, content: WriteContent) {
  const { method, path } = writeRoute(name);
  const ids: Record<string, string> = { ...content.ids, document };
  return {
    method,
    path: path.replaceAll(/:(\w+)/gu, (_, key: string) => {
      const id = ids[key];
      if (!id) throw new ConnectorError("internal");
      return encodeURIComponent(id);
    }),
    query: content.query,
    body: content.body,
  } satisfies HttpRequest;
}
