import { ConnectorError, type EditSpot } from "@mcode/shared";
import type { EditOutline, TextBlock } from "#src/connectors/editingData.js";
import { BLOCK, elementsOf, readDocxBlocks, textFieldOf, type DocxBlock } from "../docxBlocks.js";
import { mentionedPeople, type InlineContext } from "../docxText.js";
import { labelsOf } from "../labels.js";
import { countOf, fieldsOf, listOf, type Fields } from "../payload.js";
import { contentMark, isRewritable, plainText, readPieces, type Piece } from "./docxElements.js";
import type { EditTarget } from "./operation.js";

/** 文档里的一段文字。 */
export interface DocxText {
  block: DocxBlock;
  elements: Fields[];
  pieces: Piece[];
  item: TextBlock;
}

/** 整篇文档在同一个版本上的样子。 */
export interface DocxDocument {
  revision: number;
  root: string;
  blocks: ReadonlyMap<string, DocxBlock>;
  /** 按阅读顺序；空的段落也在里面，表格以外的空段落不给上层看。 */
  texts: ReadonlyMap<string, DocxText>;
  unread: number;
}

export async function readDocx(target: EditTarget): Promise<DocxDocument> {
  const { api, document, scope } = target;
  const info = await api.data(
    { route: "docx-info", path: `/docx/v1/documents/${document}` },
    scope,
  );
  const revision = countOf(fieldsOf(info.document).revision_id);
  const list = await readAt(target, revision);
  const [page] = list;
  if (page?.type !== BLOCK.page) throw new ConnectorError("platform-changed");

  const blocks = new Map(list.map((block) => [block.id, block]));
  const elements = list.flatMap((block) => {
    const field = textFieldOf(block);
    return field ? elementsOf(field) : [];
  });
  const names = await namesIn(target, elements);
  return { revision, root: page.id, blocks, ...collect(page, blocks, names) };
}

/** 这些文字里 @ 到的人叫什么。 */
export async function namesIn(
  { api, people, scope }: EditTarget,
  elements: readonly Fields[],
): Promise<InlineContext> {
  const { brand } = await api.account(scope);
  return {
    labels: labelsOf(brand),
    people: await people.lookup(mentionedPeople(elements), scope),
  };
}

/** 刚刚还能读，读这个版本却没有权限或说它太旧：有人在中间改过。 */
async function readAt({ api, document, scope }: EditTarget, revision: number) {
  try {
    return await readDocxBlocks(api, document, scope, revision);
  } catch (error) {
    if (error instanceof ConnectorError && error.code === "document-forbidden")
      throw new ConnectorError("conflict", { traceId: error.traceId });
    throw error;
  }
}

/** 段落、标题、列表之外，只有这几种块能单独改文字。 */
const EDITABLE: ReadonlySet<number> = new Set([
  BLOCK.text,
  BLOCK.bullet,
  BLOCK.ordered,
  BLOCK.code,
  BLOCK.quote,
  BLOCK.todo,
]);

/** 自己没有文字、但里面的块照常往下读的。 */
const CONTAINERS: ReadonlySet<number> = new Set([
  BLOCK.callout,
  BLOCK.grid,
  BLOCK.gridColumn,
  BLOCK.quoteContainer,
  BLOCK.okr,
  BLOCK.agenda,
  BLOCK.agendaItem,
  BLOCK.agendaContent,
  BLOCK.view,
]);

function collect(
  page: DocxBlock,
  blocks: ReadonlyMap<string, DocxBlock>,
  names: InlineContext,
): Pick<DocxDocument, "texts" | "unread"> {
  const texts = new Map<string, DocxText>();
  const visited = new Set<string>();
  let unread = 0;
  let heading: string | null = null;
  let paragraphs = 0;
  let tables = 0;

  /** 同一个块出现两次会没完没了。 */
  const childrenOf = (block: DocxBlock) =>
    block.children.flatMap((id) => {
      const child = blocks.get(id);
      if (!child || visited.has(id)) throw new ConnectorError("platform-changed");
      visited.add(id);
      return [child];
    });

  const addText = (block: DocxBlock, field: Fields, cell: Cell | null) => {
    const elements = elementsOf(field);
    const pieces = readPieces(elements, names);
    unread += pieces.filter(({ kind }) => kind === "fixed").length;
    const text = plainText(pieces);
    const isHeading = isHeadingType(block.type);
    if (isHeading && !cell && text) {
      heading = text;
      paragraphs = -1;
    }
    const spot: EditSpot = cell
      ? { kind: "table-cell", heading, table: cell.table, row: cell.row, column: cell.column() }
      : { kind: "paragraph", heading, index: text ? ++paragraphs : paragraphs };
    texts.set(block.id, {
      block,
      elements,
      pieces,
      item: {
        blockId: block.id,
        kind: cell ? "cell" : kindOf(block, blocks),
        spot,
        text,
        editable: (isHeading || EDITABLE.has(block.type)) && !cell?.covered && isRewritable(pieces),
        mark: contentMark(elements),
      },
    });
  };

  const readTable = (table: DocxBlock) => {
    const number = ++tables;
    const { columns, covered } = readShape(table);
    const cells = childrenOf(table);
    const firstOf = (index: number) => {
      const lines = cells[index]?.children.flatMap((id) => texts.get(id)?.item.text || []);
      return lines?.join(" ") || null;
    };
    for (const [index, cell] of cells.entries()) {
      const column = index % columns;
      for (const child of childrenOf(cell)) {
        visit(child, {
          table: number,
          row: Math.floor(index / columns) + 1,
          column: () => (index < columns ? null : firstOf(column)),
          covered: covered.has(index),
        });
      }
    }
  };

  const visit = (block: DocxBlock, cell: Cell | null) => {
    const field = textFieldOf(block);
    if (field) addText(block, field, cell);
    else if (block.type === BLOCK.table) return readTable(block);
    else if (block.type !== BLOCK.divider && !CONTAINERS.has(block.type)) unread++;
    for (const child of childrenOf(block)) visit(child, cell);
  };

  visited.add(page.id);
  for (const child of childrenOf(page)) visit(child, null);
  return { texts, unread };
}

interface Cell {
  table: number;
  row: number;
  /** 第一行这一列写的字；第一行自己没有。 */
  column(): string | null;
  /** 被合并进别的格子，写了也看不到。 */
  covered: boolean;
}

function readShape(table: DocxBlock): { columns: number; covered: ReadonlySet<number> } {
  const { property } = fieldsOf(table.fields.table);
  const { column_size: width, merge_info: merges } = fieldsOf(property);
  const columns = countOf(width);
  if (columns === 0) throw new ConnectorError("platform-changed");
  const covered = new Set<number>();
  for (const [index, item] of listOf(merges ?? []).entries()) {
    const span = fieldsOf(item);
    const [down, across] = [countOf(span.row_span ?? 1), countOf(span.col_span ?? 1)];
    for (let row = 0; row < down; row++)
      for (let column = 0; column < across; column++)
        if (row > 0 || column > 0) covered.add(index + row * columns + column);
  }
  return { columns, covered };
}

function isHeadingType(type: number): boolean {
  return type >= BLOCK.heading1 && type <= BLOCK.heading9;
}

function kindOf(block: DocxBlock, blocks: ReadonlyMap<string, DocxBlock>): TextBlock["kind"] {
  if (isHeadingType(block.type)) return "heading";
  switch (block.type) {
    case BLOCK.quote:
      return "quote";
    case BLOCK.bullet:
    case BLOCK.ordered:
    case BLOCK.todo:
      return "list";
    case BLOCK.text: {
      const parent = block.parent === null ? undefined : blocks.get(block.parent);
      return parent?.type === BLOCK.quoteContainer ? "quote" : "paragraph";
    }
    default:
      return "other";
  }
}

/** 给上层看的：空段落不列，表格里的空格子要列，不然填不进去。 */
export function visibleTexts({ texts }: DocxDocument): TextBlock[] {
  return [...texts.values()].flatMap(({ item }) =>
    item.text || item.kind === "cell" ? [item] : [],
  );
}

export function headingsOf({ texts }: DocxDocument): EditOutline["headings"] {
  return [...texts.values()].flatMap(({ block, item: { blockId, text, kind } }) =>
    kind === "heading" && text ? [{ blockId, level: block.type - BLOCK.heading1 + 1, text }] : [],
  );
}
