import { ConnectorError, type ConnectorIssueCode } from "@mcode/shared";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { isTransient } from "./apiErrors.js";
import { readBitable, readBitableInfo } from "./bitable.js";
import {
  BLOCK,
  elementsOf,
  readBlocksBelow,
  readDocxBlocks,
  textFieldOf,
  type DocxBlock,
} from "./docxBlocks.js";
import { renderDocx, type EmbeddedTable } from "./docxMarkdown.js";
import { mentionedPeople } from "./docxText.js";
import { labelsOf } from "./labels.js";
import { markdownText, mergedTable } from "./markdownText.js";
import { fieldsOf, optionalText } from "./payload.js";
import type { PeopleNames } from "./people.js";
import { tokenOf } from "./remoteIds.js";
import { readSpreadsheet } from "./spreadsheet.js";

/** 读一篇新版文档：正文、同步块、嵌入的表格和人名都取齐，再拼成 Markdown。 */
export async function readDocx(
  api: FeishuApi,
  people: PeopleNames,
  document: string,
  scope: CallScope,
): Promise<{ text: string; unreadParts: number }> {
  const blocks = new Map<string, DocxBlock>();
  const references = new Map<string, readonly string[]>();
  const add = (items: readonly DocxBlock[]) => {
    for (const block of items) if (!blocks.has(block.id)) blocks.set(block.id, block);
  };
  add(await readDocxBlocks(api, document, scope));

  // 同步过来的内容里还可能有同步块；遍历 Map 时新加入的块也会轮到。
  for (const block of blocks.values()) {
    if (block.type !== BLOCK.syncedReference) continue;
    const below = await readable(() => readReference(api, block, scope));
    if (!below) continue;
    add(below.blocks);
    references.set(block.id, below.roots);
  }

  const tables = new Map<string, EmbeddedTable>();
  for (const block of blocks.values()) {
    if (block.type !== BLOCK.sheet && block.type !== BLOCK.bitable) continue;
    const table = await readable(() => readEmbedded(api, block, scope));
    if (table) tables.set(block.id, table);
  }

  const mentioned = [...blocks.values()].flatMap((block) => {
    const field = textFieldOf(block);
    return field ? mentionedPeople(elementsOf(field)) : [];
  });
  const { brand } = await api.account(scope);
  const { markdown, unreadParts } = renderDocx({
    rootId: document,
    blocks,
    references,
    tables,
    people: mentioned.length > 0 ? await people.lookup(mentioned, scope) : new Map(),
    labels: labelsOf(brand),
  });
  return { text: markdown, unreadParts };
}

/**
 * 嵌入的部分可能没有权限或者已经删除，其余正文照常读，这一处算没读出来。断网、限流、平台故障
 * 要停下来重试：记成“没读出来”的话，文档不再修改就不会再读第二次。
 */
async function readable<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    const refused = error.code === "platform-failed" && !isTransient(error);
    if (refused || PART_ISSUES.has(error.code)) return null;
    throw error;
  }
}

const PART_ISSUES: ReadonlySet<ConnectorIssueCode> = new Set([
  "document-forbidden",
  "document-removed",
  "document-restricted",
  "document-unsupported",
  "document-too-large",
]);

async function readReference(
  api: FeishuApi,
  block: DocxBlock,
  scope: CallScope,
): Promise<{ blocks: DocxBlock[]; roots: string[] } | null> {
  const reference = fieldsOf(block.fields.reference_synced);
  const document = optionalText(reference.source_document_id);
  const source = optionalText(reference.source_block_id);
  // 平台说明里这两项都可以没有。
  if (!document || !source) return null;
  const origin = { document: tokenOf(document), block: tokenOf(source) };
  const blocks = await readBlocksBelow(api, origin, scope);
  const roots = blocks.filter(({ parent }) => parent === origin.block).map(({ id }) => id);
  return { blocks, roots };
}

/** 块里只有“表格 token_子表 id”，内容要到表格那边去取。 */
async function readEmbedded(
  api: FeishuApi,
  block: DocxBlock,
  scope: CallScope,
): Promise<EmbeddedTable | null> {
  const field = block.type === BLOCK.sheet ? block.fields.sheet : block.fields.bitable;
  const token = optionalText(fieldsOf(field).token) ?? "";
  const split = token.lastIndexOf("_");
  if (split <= 0) return null;
  const [owner, part] = [tokenOf(token.slice(0, split)), tokenOf(token.slice(split + 1))];
  const { sheets, unread } =
    block.type === BLOCK.sheet
      ? await readSpreadsheet(api, owner, scope, part)
      : await readBitable(api, await readBitableInfo(api, owner, scope), scope, part);
  const [sheet] = sheets;
  if (!sheet) return null;
  const rows = [...(sheet.columns ? [sheet.columns] : []), ...sheet.rows];
  const cells = rows.map((row) => row.map(markdownText));
  const blocks = mergedTable(cells, sheet.merges ? [...sheet.merges] : []);
  const { brand } = await api.account(scope);
  return {
    // 写成 Markdown 之后看不出这张表少了行，要在表后面说明。
    blocks: sheet.truncated ? [...blocks, labelsOf(brand).partialTable] : blocks,
    unread: unread + (sheet.truncated ? 1 : 0),
  };
}
