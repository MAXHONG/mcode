import { ConnectorError } from "@mcode/shared";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { ACCOUNT_ISSUES } from "./documentFacts.js";
import { eachPage, fieldsOf, pageOf, textOf } from "./payload.js";
import { encodeDocument, isReadable, tokenOf } from "./remoteIds.js";
import { SEARCH_SCOPE } from "./scopes.js";
import { readWikiNode } from "./wikiNodes.js";

/** 平台的上限。 */
const MAX_QUERY_CHARS = 30;
const PAGE_SIZE = 20;
/** 知识库的结果只给节点，每个都要再查一次；这个接口每分钟只有一百次，不能全花在搜索上。 */
const MAX_NODE_LOOKUPS = 10;

/** 用飞书自己的搜索缩小范围，按相关度返回。没有搜索权限时返回空，不影响本地检索。 */
export async function searchDocuments(
  api: FeishuApi,
  terms: readonly string[],
  limit: number,
  scope: CallScope,
): Promise<string[]> {
  const query = queryOf(terms);
  const { scopes } = await api.account(scope);
  if (!query || limit <= 0 || !scopes.includes(SEARCH_SCOPE)) return [];

  const found = new Set<string>();
  let lookups = 0;
  const pages = eachPage(async (pageToken) => {
    const body = {
      query,
      doc_filter: {},
      wiki_filter: {},
      page_size: Math.min(PAGE_SIZE, limit),
      ...(pageToken ? { page_token: pageToken } : {}),
    };
    const path = "/search/v2/doc_wiki/search";
    const request = { route: "document-search", method: "POST", path, body } as const;
    return pageOf(await api.data(request, scope), "res_units");
  });
  for await (const units of pages) {
    for (const item of units) {
      const unit = fieldsOf(item);
      const meta = fieldsOf(unit.result_meta);
      const token = tokenOf(meta.token);
      if (unit.entity_type === "WIKI") {
        if (++lookups > MAX_NODE_LOOKUPS) continue;
        const document = await documentOfNode(api, token, scope);
        if (document) found.add(document);
      } else {
        const type = textOf(meta.doc_types).toLowerCase();
        if (isReadable(type)) found.add(encodeDocument({ type, token }));
      }
      if (found.size >= limit) return [...found];
    }
  }
  return [...found];
}

/** 词太长时从后往前去掉，不把一个词截成半个。 */
function queryOf(terms: readonly string[]): string {
  let query = "";
  for (const term of terms.map((word) => word.trim()).filter(Boolean)) {
    const next = query ? `${query} ${term}` : term;
    if ([...next].length > MAX_QUERY_CHARS) break;
    query = next;
  }
  return query || [...(terms[0] ?? "").trim()].slice(0, MAX_QUERY_CHARS).join("");
}

async function documentOfNode(
  api: FeishuApi,
  token: string,
  scope: CallScope,
): Promise<string | null> {
  try {
    const node = await readWikiNode(api, token, scope);
    const { type, documentToken } = node;
    return isReadable(type) ? encodeDocument({ type, token: documentToken }) : null;
  } catch (error) {
    // 搜索索引比知识库慢，结果里可能有刚删除的节点。
    if (!(error instanceof ConnectorError) || ACCOUNT_ISSUES.has(error.code)) throw error;
    return null;
  }
}
