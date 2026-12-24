import type { EditSpot } from "@mcode/shared";
import type { TextBlock } from "../../connectors/editingData.js";
import { blockText, isTextBlock, isUnreadable, unreadParts } from "./blockText.js";
import { digestOf, type DocNode, isNode, nodeId } from "./jsonml.js";

/**
 * 文字文档拆成一段一段。平台只能单独改最外层的块，所以每一处都记着它在哪一个最外层的块里：
 * 表格的一格要连整张表格一起换，分栏、高亮块里面的只能看。
 */

export interface TextPlace extends TextBlock {
  /** 最外层的块。 */
  top: DocNode;
  /** 这一处自己；最外层的段落就是 top。 */
  node: DocNode;
}

/** 编号里带上最外层的块：单独读一格时，平台只认最外层的编号。 */
function encodeBlockId(top: string, inner: string | null): string {
  return inner === null ? top : JSON.stringify([top, inner]);
}

export function decodeBlockId(blockId: string): { top: string; inner: string | null } {
  if (!blockId.startsWith("[")) return { top: blockId, inner: null };
  try {
    const [top, inner] = JSON.parse(blockId) as unknown[];
    if (typeof top === "string" && typeof inner === "string") return { top, inner };
  } catch {
    // 不是我们编的，当成普通编号去找，找不到就是没有了。
  }
  return { top: blockId, inner: null };
}

export function topBlocks(root: DocNode): DocNode[] {
  return root.children.filter(isNode);
}

export function readPlaces(root: DocNode): { places: TextPlace[]; unread: number } {
  const reader = new PlaceReader();
  for (const top of topBlocks(root)) reader.top(top);
  return { places: reader.places, unread: reader.unread };
}

const SILENT_TAGS = new Set(["hr", "toc"]);

class PlaceReader {
  readonly places: TextPlace[] = [];
  unread = 0;
  private heading: string | null = null;
  /** 这个标题下面有几段了，不算空段落。 */
  private paragraphs = 0;
  private tables = 0;

  top(top: DocNode): void {
    if (isTextBlock(top)) return this.paragraph(top, top, true);
    if (isTable(top)) return this.table(top);
    this.nested(top, top);
  }

  private nested(top: DocNode, node: DocNode): void {
    if (SILENT_TAGS.has(node.tag)) return;
    if (isUnreadable(node)) this.unread++;
    else if (isTextBlock(node)) this.paragraph(top, node, false);
    else if (node.tag === "code") this.other(top, node, String(node.attrs.code ?? ""));
    else for (const child of node.children) if (isNode(child)) this.nested(top, child);
  }

  private paragraph(top: DocNode, node: DocNode, editable: boolean): void {
    const text = blockText(node);
    this.unread += unreadParts(node);
    const heading = node.tag !== "p";
    if (heading && text.trim()) {
      this.heading = text.trim();
      this.paragraphs = 0;
    }
    const kind = heading
      ? "heading"
      : node.attrs.list
        ? "list"
        : (node.attrs.quote ?? node.attrs.blockquote)
          ? "quote"
          : "paragraph";
    this.add(top, node, { kind, text, editable, spot: this.paragraphSpot(heading, text) });
  }

  private other(top: DocNode, node: DocNode, text: string): void {
    if (!text.trim()) return;
    this.add(top, node, {
      kind: "other",
      text,
      editable: false,
      spot: this.paragraphSpot(false, text),
    });
  }

  private paragraphSpot(heading: boolean, text: string): EditSpot {
    if (!heading && text.trim()) this.paragraphs++;
    const index = heading ? 0 : Math.max(this.paragraphs, 1);
    return { kind: "paragraph", heading: this.heading, index };
  }

  private table(top: DocNode): void {
    this.tables++;
    const cells = tableCells(top);
    const names = new Map(
      cells.filter(({ row }) => row === 0).map(({ column, node }) => [column, blockText(node)]),
    );
    for (const { node, key, row, column } of cells) {
      this.unread += unreadParts(node);
      this.add(
        top,
        node,
        {
          kind: "cell",
          text: blockText(node),
          editable: true,
          spot: {
            kind: "table-cell",
            heading: this.heading,
            table: this.tables,
            row: row + 1,
            column: names.get(column)?.trim() || null,
          },
        },
        key,
      );
    }
  }

  private add(
    top: DocNode,
    node: DocNode,
    block: Pick<TextBlock, "kind" | "text" | "editable" | "spot">,
    key = nodeId(node),
  ): void {
    const topId = nodeId(top);
    // 没有编号就没有办法指明是哪一块，只能看。
    const editable = block.editable && topId !== null && key !== null;
    const inner = node === top ? null : (key ?? `@${this.places.length}`);
    this.places.push({
      ...block,
      blockId: encodeBlockId(topId ?? `@${this.places.length}`, inner),
      editable,
      mark: digestOf(node),
      top,
      node,
    });
  }
}

function isTable(node: DocNode): boolean {
  return node.tag === "table" && node.attrs.sr !== true;
}

export interface TableCell {
  node: DocNode;
  /** 单元格自己的编号；没有时用行列位置。 */
  key: string;
  row: number;
  /** 算上前面跨列、跨行的格子，真正在第几列。 */
  column: number;
}

export function tableCells(table: DocNode): TableCell[] {
  const cells: TableCell[] = [];
  /** 每一列被上面跨行的格子占到第几行。 */
  const occupied: number[] = [];
  const rows = table.children.filter(isNode).filter(({ tag }) => tag === "tr");
  for (const [row, { children }] of rows.entries()) {
    let column = 0;
    for (const node of children.filter(isNode)) {
      if (node.tag !== "tc") continue;
      while ((occupied[column] ?? 0) > row) column++;
      cells.push({ node, key: nodeId(node) ?? `@${row},${column}`, row, column });
      const until = row + spanOf(node.attrs.rowSpan);
      for (let left = spanOf(node.attrs.colSpan); left > 0; left--) occupied[column++] = until;
    }
  }
  return cells;
}

const spanOf = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? Math.min(value, 1_000) : 1;

/** 最外层的块里的这一处：整块，或表格里的一格。 */
export function partOf(top: DocNode, inner: string | null): DocNode | null {
  if (inner === null) return top;
  if (!isTable(top)) return null;
  return tableCells(top).find(({ key }) => key === inner)?.node ?? null;
}

/** 换掉其中一处，其余的都用现在的。 */
export function withPart(top: DocNode, inner: string | null, part: DocNode): DocNode {
  if (inner === null) return part;
  const old = partOf(top, inner);
  const swap = (node: DocNode): DocNode => ({
    ...node,
    children: node.children.map((child) =>
      child === old ? part : isNode(child) ? swap(child) : child,
    ),
  });
  return swap(top);
}
