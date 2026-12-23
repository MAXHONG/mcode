import { type DefaultTreeAdapterTypes as Tree, parse, parseFragment } from "parse5";
import type { ParsedDocument } from "../contract.js";
import { lineAnchor } from "../anchors.js";
import { DocumentBuilder } from "../documentBuilder.js";
import { type CellMerge, shapeTable } from "../tableShape.js";
import { MAX_TABLE_COLUMNS, MAX_TABLE_ROWS } from "../tableLimits.js";
import { cleanText, joinWrapped } from "../textTools.js";

const SKIPPED = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "object",
  "svg",
  "math",
  "canvas",
  "audio",
  "video",
  "head",
  "select",
  "textarea",
]);
/** 其余标签都按行内处理：Word 另存的网页里有 <st1:date> 这类自造标签，不能把一句话拆开。 */
const BLOCK = new Set(
  (
    "address article aside blockquote body caption center col colgroup dd details dialog dir div dl " +
    "dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 header hr html " +
    "legend li listing main menu nav noframes ol optgroup option p plaintext pre search section " +
    "summary table tbody td tfoot th thead tr ul xmp"
  ).split(" "),
);
/** 作废的文字要标出来，否则会多出一个看似有效的数字。 */
const STRUCK = new Set(["del", "s", "strike"]);
const MAX_LIST_CHARS = 2_000;
const MAX_SPAN = 1_000;

function isElement(node: Tree.ChildNode): node is Tree.Element {
  return "tagName" in node;
}

function isText(node: Tree.ChildNode): node is Tree.TextNode {
  return node.nodeName === "#text";
}

function childrenOf(element: Tree.Element): Tree.Element[] {
  return element.childNodes.filter(isElement);
}

function hasDescendant(element: Tree.Element, names: ReadonlySet<string>): boolean {
  return childrenOf(element).some(
    (child) => names.has(child.tagName) || hasDescendant(child, names),
  );
}

/** HTML 源码里的换行等于空格，但中文之间的换行只是排版。 */
function collapse(text: string): string {
  return text.replace(/[ \t\n\f]+/gu, (space, offset: number) => {
    if (!space.includes("\n")) return " ";
    const before = text[offset - 1] ?? "";
    const after = text[offset + space.length] ?? "";
    return before && after && joinWrapped(before, after) === before + after ? "" : " ";
  });
}

/** 元素内的可见文字；块级元素和 <br> 换行，表格单元格之间用空格隔开。 */
function visibleText(node: Tree.ChildNode, preformatted = false): string {
  if (isText(node)) return preformatted ? node.value : collapse(node.value);
  if (!isElement(node) || SKIPPED.has(node.tagName)) return "";
  if (node.tagName === "br") return "\n";
  if (node.tagName === "img") {
    return node.attrs.find((attribute) => attribute.name === "alt")?.value ?? "";
  }
  // rt 是拼音等注音，混进正文会让摘录对不上。
  if (node.tagName === "rt" || node.tagName === "rp") return "";
  const inner = node.childNodes
    .map((child) => visibleText(child, preformatted || node.tagName === "pre"))
    .join("");
  if (node.tagName === "td" || node.tagName === "th") return `${inner} `;
  if (STRUCK.has(node.tagName) && inner.trim()) return `~~${inner}~~`;
  return BLOCK.has(node.tagName) ? `\n${inner}\n` : inner;
}

function blockText(node: Tree.ChildNode): string {
  return cleanText(visibleText(node))
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

function listText(list: Tree.Element, depth: number): Array<{ item: Tree.Element; text: string }> {
  let number = Number(list.attrs.find((attribute) => attribute.name === "start")?.value ?? 1);
  return childrenOf(list)
    .filter((child) => child.tagName === "li")
    .map((item) => {
      const marker = list.tagName === "ol" ? `${number}.` : "-";
      number += 1;
      const nested = childrenOf(item).filter(isList);
      const own = item.childNodes
        .filter((child) => !isElement(child) || !isList(child))
        .map((child) => visibleText(child))
        .join("");
      const lines = cleanText(own)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const indent = "  ".repeat(depth);
      const text = [
        `${indent}${marker} ${lines.join(" ")}`,
        ...nested.flatMap((child) => listText(child, depth + 1).map((entry) => entry.text)),
      ].join("\n");
      return { item, text };
    });
}

function isList(element: Tree.Element): boolean {
  return element.tagName === "ul" || element.tagName === "ol";
}

function rowsOf(table: Tree.Element): Tree.Element[] {
  return childrenOf(table).flatMap((child) =>
    child.tagName === "tr"
      ? [child]
      : /^t(?:head|body|foot)$/u.test(child.tagName)
        ? childrenOf(child).filter((row) => row.tagName === "tr")
        : [],
  );
}

function spanOf(cell: Tree.Element, name: "colspan" | "rowspan"): number {
  const value = Number(cell.attrs.find((attribute) => attribute.name === name)?.value ?? 1);
  return Number.isInteger(value) && value > 0 ? Math.min(value, MAX_SPAN) : 1;
}

function readGrid(rows: readonly Tree.Element[]) {
  const cells: string[][] = rows.map(() => []);
  const taken: boolean[][] = rows.map(() => []);
  const merges: CellMerge[] = [];
  let truncated = false;
  rows.forEach((row, top) => {
    let left = 0;
    for (const cell of childrenOf(row)) {
      if (cell.tagName !== "td" && cell.tagName !== "th") continue;
      while (taken[top]![left]) left += 1;
      if (left >= MAX_TABLE_COLUMNS) {
        truncated = true;
        break;
      }
      const right = Math.min(left + spanOf(cell, "colspan"), MAX_TABLE_COLUMNS) - 1;
      const bottom = Math.min(top + spanOf(cell, "rowspan"), rows.length) - 1;
      for (let line = top; line <= bottom; line += 1) {
        for (let column = left; column <= right; column += 1) {
          taken[line]![column] = true;
          cells[line]![column] ??= "";
        }
      }
      cells[top]![left] = blockText(cell);
      if (right > left || bottom > top) merges.push({ top, bottom, left, right });
      left = right + 1;
    }
  });
  return { cells: cells.map((row) => Array.from(row, (cell) => cell ?? "")), merges, truncated };
}

const NESTED_TABLE = new Set(["table"]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

const PROSE = new Set(["p", "ul", "ol", "div"]);

/** 标题下面还有正文的单元格，是一篇文章而不是一个值。 */
function isArticle(cell: Tree.Element): boolean {
  const hasProse = (element: Tree.Element): boolean =>
    childrenOf(element).some((child) =>
      hasDescendant(child, HEADINGS) ? hasProse(child) : PROSE.has(child.tagName),
    );
  return hasDescendant(cell, HEADINGS) && hasProse(cell);
}

/** 邮件和旧网页用表格排版：只有一列、里面还有表格、大半文字在一篇文章里，或者一半以上的单元格带标题。 */
function isLayoutTable(rows: readonly Tree.Element[]): boolean {
  const cells = rows.flatMap(childrenOf);
  if (Math.max(0, ...rows.slice(0, 200).map((row) => childrenOf(row).length)) < 2) return true;
  if (cells.some((cell) => hasDescendant(cell, NESTED_TABLE))) return true;
  const sizeOf = (items: readonly Tree.Element[]) =>
    items.reduce((sum, cell) => sum + visibleText(cell).trim().length, 0);
  const articles = cells.filter(isArticle);
  if (articles.length > 0 && sizeOf(articles) * 2 >= sizeOf(cells)) return true;
  const withHeading = cells.filter((cell) => hasDescendant(cell, HEADINGS)).length;
  return withHeading > 0 && withHeading * 2 >= cells.length;
}

class HtmlReader {
  #inline = "";
  /** 当前在几层 <del> 里面；包着整段内容的删除线要逐行标出来。 */
  #struck = 0;
  #from = 0;
  #to = 0;

  constructor(
    private readonly builder: DocumentBuilder,
    private readonly lineOffset: number,
  ) {}

  read(nodes: readonly Tree.ChildNode[]): void {
    for (const node of nodes) this.#visit(node);
    this.#flush();
  }

  #visit(node: Tree.ChildNode): void {
    if (isText(node)) {
      this.#append(node, collapse(node.value));
      return;
    }
    if (!isElement(node) || SKIPPED.has(node.tagName)) return;
    const name = node.tagName;
    if (!BLOCK.has(name) && !hasBlockContent(node)) {
      this.#append(node, visibleText(node));
      return;
    }
    if (!BLOCK.has(name)) {
      const isStruck = STRUCK.has(name);
      if (isStruck) this.#flush();
      if (isStruck) this.#struck += 1;
      for (const child of node.childNodes) this.#visit(child);
      if (isStruck) this.#flush();
      if (isStruck) this.#struck -= 1;
      return;
    }
    this.#flush();
    if (/^h[1-6]$/u.test(name)) {
      this.builder.heading(this.#anchor(node), Number(name[1]), this.#mark(visibleText(node)));
    } else if (isList(node)) this.#list(node);
    else if (name === "table") this.#table(node);
    else if (name === "pre") this.builder.text(this.#anchor(node), visibleText(node, true));
    else for (const child of node.childNodes) this.#visit(child);
    this.#flush();
  }

  #append(node: Tree.ChildNode, text: string): void {
    if (!this.#inline && !text.trim()) return;
    const location = node.sourceCodeLocation;
    if (!this.#inline) this.#from = location?.startLine ?? 1;
    this.#inline += text;
    if (text.trim()) this.#to = location?.endLine ?? this.#from;
  }

  #flush(): void {
    const text = this.#inline
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
    this.#inline = "";
    if (text) this.builder.text(this.#lines(this.#from, this.#to), this.#mark(text));
  }

  #mark(text: string): string {
    if (this.#struck === 0) return text;
    return text
      .replaceAll("~~", "")
      .split("\n")
      .map((line) => (line.trim() ? `~~${line.trim()}~~` : line))
      .join("\n");
  }

  #lines(from: number, to: number): string {
    return lineAnchor(from + this.lineOffset, to + this.lineOffset);
  }

  #anchor(node: Tree.Element, last = node): string {
    const from = node.sourceCodeLocation?.startLine ?? 1;
    return this.#lines(from, last.sourceCodeLocation?.endLine ?? from);
  }

  #list(list: Tree.Element): void {
    const entries = listText(list, 0);
    let first = 0;
    while (first < entries.length) {
      let next = first + 1;
      let size = entries[first]!.text.length;
      while (next < entries.length && size + entries[next]!.text.length <= MAX_LIST_CHARS) {
        size += entries[next]!.text.length;
        next += 1;
      }
      const group = entries.slice(first, next);
      const anchor = this.#anchor(group[0]!.item, group.at(-1)!.item);
      const text = this.#mark(group.map((entry) => entry.text).join("\n"));
      this.builder.text(anchor, text, "list");
      first = next;
    }
  }

  #table(table: Tree.Element): void {
    const allRows = rowsOf(table);
    if (isLayoutTable(allRows)) {
      for (const row of allRows) {
        for (const cell of childrenOf(row)) {
          for (const child of cell.childNodes) this.#visit(child);
          this.#flush();
        }
      }
      return;
    }
    for (const caption of childrenOf(table).filter((child) => child.tagName === "caption")) {
      this.builder.text(this.#anchor(caption), blockText(caption));
    }
    const rows = allRows.slice(0, MAX_TABLE_ROWS + 1);
    const grid = readGrid(rows);
    const shape = shapeTable(grid.cells, grid.merges);
    if (!shape) return;
    for (const index of shape.leading) {
      const cells = grid.cells[index]!.filter((cell) => cell.trim());
      this.builder.text(this.#anchor(rows[index]!), cells.join("  "));
    }
    if (shape.columns.length === 0) return;
    const truncated = grid.truncated || rows.length < allRows.length;
    this.builder.table({
      columns: shape.columns,
      rows: shape.rows.map((row) => ({ anchor: this.#anchor(rows[row.index]!), cells: row.cells })),
      truncated,
      blockAnchor: (first, last) =>
        this.#anchor(
          rows[first < 0 ? shape.header : shape.rows[first]!.index]!,
          rows[last < 0 ? shape.header : shape.rows[last]!.index]!,
        ),
    });
    if (truncated) {
      this.builder.warn({ code: "content-truncated", detail: String(shape.rows.length) });
    }
  }
}

/** 编辑器常把段落、表格包在 <a> 或 <span> 里，这时按块级内容读。 */
function hasBlockContent(element: Tree.Element): boolean {
  return childrenOf(element).some((child) => BLOCK.has(child.tagName) || hasBlockContent(child));
}

function findElement(nodes: readonly Tree.ChildNode[], name: string): Tree.Element | null {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (node.tagName === name) return node;
    const found = findElement(node.childNodes, name);
    if (found) return found;
  }
  return null;
}

export function parseHtmlDocument(html: string): ParsedDocument {
  const tree = parse(html, { sourceCodeLocationInfo: true });
  const head = findElement(tree.childNodes, "head");
  const title = head && findElement(head.childNodes, "title");
  const builder = new DocumentBuilder();
  new HtmlReader(builder, 0).read(findElement(tree.childNodes, "body")?.childNodes ?? []);
  const titleText = title?.childNodes.filter(isText).map((node) => node.value);
  return builder.finish("html", titleText?.join("") ?? null);
}

/** 把一段 HTML 写进已有文档；line 是片段在原文件里的起始行。 */
export function appendHtmlFragment(builder: DocumentBuilder, html: string, line: number): void {
  const fragment = parseFragment(html, { sourceCodeLocationInfo: true });
  new HtmlReader(builder, line - 1).read(fragment.childNodes);
}

/** 一段 HTML 的可见文字，供 Markdown 列表、引用里的 HTML 使用。 */
export function htmlFragmentText(html: string): string {
  return parseFragment(html).childNodes.map(blockText).filter(Boolean).join("\n");
}

/** 还原 &amp; 等实体，供 Markdown 的行内文字使用；其中的 < 是正文，不当作标签。 */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  const { childNodes } = parseFragment(text.replaceAll("<", "&lt;"));
  return childNodes
    .filter(isText)
    .map((node) => node.value)
    .join("");
}

/** 从文件开头读取 <meta charset>；只看前 4KB 的 ASCII 部分。 */
export function declaredHtmlCharset(bytes: Uint8Array): string | null {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const match = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/iu.exec(head);
  return match?.[1] ?? null;
}
