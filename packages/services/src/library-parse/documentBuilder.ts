import { LibraryError, type LibraryFileFormat, type LibraryIssue } from "@mcode/shared";
import type { ParsedBlock, ParsedDocument, ParsedTableRow } from "./contract.js";
import { articleLabel } from "./headingRules.js";
import { cleanText, MAX_BLOCK_CHARS, singleLine, splitLongText } from "./textTools.js";

const ROWS_PER_BLOCK = 40;
/** 几百 KB 的压缩文件可以展开成上百万个段落，结果传回 Host 时会占满它的内存。 */
const MAX_BLOCKS = 200_000;
const MAX_TOTAL_CHARS = 20_000_000;
/** 平均每张图片不到这么多字、总共也不到 MIN_CHARS 时，正文多半都在图片里。 */
const MIN_CHARS_PER_IMAGE = 20;
/** 操作手册常是一步一句话配一张截图，字数超过这里就照常导入。 */
const MIN_CHARS = 30;
/** 更长的“标题”是误用了标题样式的正文，放进章节路径会淹没真正的章节名。 */
const MAX_HEADING_CHARS = 120;

export interface TableInput {
  /** 缺省为“表格 N”。 */
  name?: string;
  columns: string[];
  rows: ParsedTableRow[];
  truncated?: boolean;
  /** 由第 first 行到第 last 行（下标，含）组成的块的定位符；没有数据行时两者都是 -1。 */
  blockAnchor(first: number, last: number): string;
}

interface Heading {
  level: number;
  text: string;
}

/** 当前所在的条款，只作为章节路径的最后一级，没有对应的标题块。 */
interface Article {
  label: string;
  number: number;
  /** 编号跳过了几条时，跳之前的编号；后来又接上它，说明中间那条只是引用。 */
  before: number | null;
}

function tableRow(cells: readonly string[]): string {
  return `| ${cells.map((cell) => cell.replace(/\s*\n\s*/gu, " ").replaceAll("|", "\\|")).join(" | ")} |`;
}

/** 各格式共用的输出端：维护章节路径、保证定位符唯一、拆分过长的内容。 */
export class DocumentBuilder {
  readonly #blocks: ParsedBlock[] = [];
  readonly #tables: ParsedDocument["tables"] = [];
  readonly #warnings: LibraryIssue[] = [];
  readonly #anchorUses = new Map<string, number>();
  readonly #tableChunks: { anchor: string; rows: ParsedTableRow[] }[] = [];
  readonly #numberFirst: boolean;
  #charCount = 0;
  #unread = 0;
  #headings: Heading[] = [];
  #article: Article | null = null;

  /** numberFirst：同一位置的第一块也带 `#1`，把 `page:5` 留给整页。 */
  constructor(options: { numberFirst?: boolean } = {}) {
    this.#numberFirst = options.numberFirst ?? false;
  }

  get isEmpty(): boolean {
    return this.#blocks.length === 0;
  }

  heading(anchor: string, level: number, rawText: string): void {
    const text = singleLine(rawText);
    if (!text) return;
    if (text.length > MAX_HEADING_CHARS) {
      this.text(anchor, rawText);
      return;
    }
    const clamped = Math.min(9, Math.max(1, level));
    this.#headings = this.#headings.filter((item) => item.level < clamped);
    this.#article = null;
    this.#push(this.#uniqueAnchor(anchor), "heading", text, clamped);
    this.#headings.push({ level: clamped, text });
  }

  text(anchor: string, rawText: string, kind: "text" | "list" = "text"): void {
    const text = cleanText(rawText).trim();
    if (!text) return;
    for (const part of splitLongText(text)) {
      const [first = "", ...rest] = part.split("\n");
      const opened = this.#nextArticle(first);
      if (opened !== this.#article) {
        // 条款自己的那一段不挂在上一条下面。
        this.#article = null;
        this.#headings = this.#headings.filter((item) => !articleLabel(item.text));
      }
      this.#push(this.#uniqueAnchor(anchor), kind, part);
      this.#article = opened;
      // 不空行的制度一段里有好几条，后面的内容属于最后一条。
      for (const line of rest) this.#article = this.#nextArticle(line);
    }
  }

  /**
   * 这一行之后所在的条款。编号可以跳（原文缺条、附件重新从第一条开始）；
   * 往回跳的分不清是引用还是编号有误，宁可不写条款，也不能沿用旧的。
   */
  #nextArticle(line: string): Article | null {
    const label = articleLabel(line);
    const known = this.#article;
    if (!label) return known;
    if (!known || label.number === 1 || label.number === known.number + 1) {
      return { ...label, before: null };
    }
    if (label.number === (known.before ?? Number.NaN) + 1) return { ...label, before: null };
    return label.number > known.number ? { ...label, before: known.number } : null;
  }

  table(input: TableInput): void {
    const { columns, rows } = input;
    const header = `${tableRow(columns)}\n${tableRow(columns.map(() => "---"))}`;
    let first = 0;
    do {
      const lines: string[] = [];
      let size = header.length;
      let next = first;
      while (next < rows.length && lines.length < ROWS_PER_BLOCK) {
        const line = tableRow(rows[next]!.cells);
        if (lines.length > 0 && size + line.length > MAX_BLOCK_CHARS) break;
        lines.push(line);
        size += line.length + 1;
        next += 1;
      }
      const last = rows.length > 0 ? next - 1 : -1;
      const anchor = this.#uniqueAnchor(input.blockAnchor(rows.length > 0 ? first : -1, last));
      this.#push(anchor, "table", [header, ...lines].join("\n"));
      this.#tableChunks.push({ anchor, rows: rows.slice(first, next) });
      first = next;
    } while (first < rows.length);
    this.#tables.push({
      name: input.name ?? `表格 ${this.#tables.length + 1}`,
      headingPath: input.name === undefined ? this.#path() : [],
      columns,
      rows,
      truncated: input.truncated ?? false,
    });
  }

  warn(issue: LibraryIssue): void {
    this.#warnings.push(issue);
  }

  /** 图片、批注、图表、嵌入对象里的文字没有读到；结束时合成一条提示。 */
  addUnread(count: number): void {
    this.#unread += count;
  }

  /** 图片里的文字读不出来：几乎没有文字时按扫描件处理。每行带一张照片的表格不是扫描件。 */
  checkImages(images: number): void {
    const enough = Math.min(images * MIN_CHARS_PER_IMAGE, MIN_CHARS);
    const hasRows = this.#tables.some((table) => table.rows.length > 0);
    if (!hasRows && this.#charCount < enough) throw new LibraryError("needs-ocr");
    this.addUnread(images);
  }

  finish(format: LibraryFileFormat, title: string | null): ParsedDocument {
    if (this.isEmpty) throw new LibraryError("file-empty");
    this.#pinSharedRows();
    if (this.#unread > 0) this.warn({ code: "parts-unread", detail: String(this.#unread) });
    return {
      format,
      title: title ? singleLine(title) || null : null,
      blocks: this.#blocks,
      tables: this.#tables,
      charCount: this.#charCount,
      warnings: this.#warnings,
    };
  }

  #path(): string[] {
    const path = this.#headings.map((item) => item.text);
    return this.#article ? [...path, this.#article.label] : path;
  }

  #push(anchor: string, kind: ParsedBlock["kind"], text: string, level: number | null = null) {
    this.#charCount += text.length;
    if (this.#blocks.length >= MAX_BLOCKS || this.#charCount > MAX_TOTAL_CHARS) {
      throw new LibraryError("file-too-large");
    }
    this.#blocks.push({ anchor, kind, level, headingPath: this.#path(), text });
  }

  #uniqueAnchor(anchor: string): string {
    const count = (this.#anchorUses.get(anchor) ?? 0) + 1;
    this.#anchorUses.set(anchor, count);
    return count === 1 && !this.#numberFirst ? anchor : `${anchor}#${count}`;
  }

  /**
   * HTML 常把几行、甚至整页写在同一行：行号分不出是哪一行，或者会先匹配到同行的别的块。
   * 这样的行改用所在块的定位符。要等全部内容写完才知道哪些行号被占用。
   */
  #pinSharedRows(): void {
    if (this.#tableChunks.length === 0) return;
    const blocksOnLine = new Map<string, number>();
    for (const { anchor } of this.#blocks) {
      const lines = /^L(\d+)(?:-L(\d+))?/u.exec(anchor);
      if (!lines) continue;
      for (let line = Number(lines[1]); line <= Number(lines[2] ?? lines[1]); line += 1) {
        blocksOnLine.set(`L${line}`, (blocksOnLine.get(`L${line}`) ?? 0) + 1);
      }
    }
    for (const { anchor, rows } of this.#tableChunks) {
      const uses = new Map<string, number>();
      for (const row of rows) uses.set(row.anchor, (uses.get(row.anchor) ?? 0) + 1);
      for (const row of rows) {
        const lines = row.anchor.split("-");
        const shared =
          uses.get(row.anchor)! > 1 ||
          this.#anchorUses.has(row.anchor) ||
          lines.some((line) => (blocksOnLine.get(line) ?? 0) > 1);
        if (shared) row.anchor = anchor;
      }
    }
  }
}
