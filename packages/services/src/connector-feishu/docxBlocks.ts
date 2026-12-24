import { ConnectorError } from "@mcode/shared";
import type { CallScope, FeishuApi } from "./apiClient.js";
import {
  countOf,
  eachPage,
  fieldsOf,
  listOf,
  optionalText,
  pageOf,
  type Fields,
} from "./payload.js";
import { tokenOf } from "./remoteIds.js";

/** 新版文档的块类型编号；没有列出的一律按“读不出来”计数。 */
export const BLOCK = {
  page: 1,
  text: 2,
  heading1: 3,
  heading9: 11,
  bullet: 12,
  ordered: 13,
  code: 14,
  quote: 15,
  todo: 17,
  bitable: 18,
  callout: 19,
  divider: 22,
  file: 23,
  grid: 24,
  gridColumn: 25,
  image: 27,
  sheet: 30,
  table: 31,
  tableCell: 32,
  view: 33,
  quoteContainer: 34,
  okr: 36,
  objective: 37,
  keyResult: 38,
  wikiCatalog: 42,
  agenda: 44,
  agendaItem: 45,
  agendaTitle: 46,
  agendaContent: 47,
  syncedSource: 49,
  syncedReference: 50,
  subPages: 51,
} as const;

export interface DocxBlock {
  id: string;
  parent: string | null;
  type: number;
  children: readonly string[];
  fields: Fields;
}

const LATEST = -1;
const PAGE_SIZE = 500;
/** 五万个块已经远远超过能整理的长度。 */
const MAX_PAGES = 100;

/** revision 给出时每一页都读那一个版本，翻页途中有人修改也不会读串；不是最新版本时要有编辑权限。 */
export function readDocxBlocks(
  api: FeishuApi,
  document: string,
  scope: CallScope,
  revision = LATEST,
): Promise<DocxBlock[]> {
  const query = { document_revision_id: revision };
  return readBlocks(api, `/docx/v1/documents/${document}/blocks`, query, scope);
}

/** 某个块下面的所有块，用来读从别的文档同步过来的内容。 */
export function readBlocksBelow(
  api: FeishuApi,
  source: { document: string; block: string },
  scope: CallScope,
): Promise<DocxBlock[]> {
  const path = `/docx/v1/documents/${source.document}/blocks/${source.block}/children`;
  const query = { with_descendants: "true", document_revision_id: LATEST };
  return readBlocks(api, path, query, scope);
}

async function readBlocks(
  api: FeishuApi,
  path: string,
  query: Record<string, string | number>,
  scope: CallScope,
): Promise<DocxBlock[]> {
  const blocks: DocxBlock[] = [];
  let pageCount = 0;
  const pages = eachPage(async (pageToken) => {
    if (++pageCount > MAX_PAGES) throw new ConnectorError("document-too-large");
    const paging = { page_size: PAGE_SIZE, page_token: pageToken };
    const request = { route: "docx-blocks", path, query: { ...query, ...paging } } as const;
    return pageOf(await api.data(request, scope), "items");
  });
  for await (const items of pages) blocks.push(...items.map(readBlock));
  return blocks;
}

function readBlock(value: unknown): DocxBlock {
  const fields = fieldsOf(value);
  return {
    id: tokenOf(fields.block_id),
    parent: optionalText(fields.parent_id),
    type: countOf(fields.block_type),
    children: listOf(fields.children ?? []).map(tokenOf),
    fields,
  };
}

/** 各种带文字的块把内容放在不同的字段里。 */
export function textFieldOf(block: DocxBlock): Fields | null {
  const { type, fields } = block;
  if (type >= BLOCK.heading1 && type <= BLOCK.heading9) {
    return fieldsOf(fields[`heading${type - BLOCK.heading1 + 1}`]);
  }
  switch (type) {
    case BLOCK.text:
      return fieldsOf(fields.text);
    case BLOCK.bullet:
      return fieldsOf(fields.bullet);
    case BLOCK.ordered:
      return fieldsOf(fields.ordered);
    case BLOCK.code:
      return fieldsOf(fields.code);
    case BLOCK.quote:
      return fieldsOf(fields.quote);
    case BLOCK.todo:
      return fieldsOf(fields.todo);
    case BLOCK.objective:
      return fieldsOf(fieldsOf(fields.okr_objective).content ?? {});
    case BLOCK.keyResult:
      return fieldsOf(fieldsOf(fields.okr_key_result).content ?? {});
    case BLOCK.agendaTitle:
      return fieldsOf(fields.agenda_item_title);
    case BLOCK.syncedSource:
      return fieldsOf(fields.source_synced);
    default:
      return null;
  }
}

export function elementsOf(field: Fields): Fields[] {
  return listOf(field.elements ?? []).map(fieldsOf);
}
