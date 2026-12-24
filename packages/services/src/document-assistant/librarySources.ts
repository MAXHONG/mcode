import { type LibraryDocument, libraryErrorCode, type LibraryIssueCode } from "@mcode/shared";
import type { LibraryTableResult } from "#src/library/catalog.js";
import { untilAborted } from "./abort.js";
import type { OpenDocument } from "./documentBook.js";
import { type GridCondition, toFilters } from "./gridSnapshot.js";
import { clipText, listText, oneLine } from "./resultText.js";
import type { TaskSession } from "./taskSession.js";
import { ToolInputError } from "./toolInput.js";

const MAX_HITS = 12;
const MAX_TITLES = 5;
/** 内容符合的也在这个结果里，多看几篇，才找得到标题符合的。 */
const MAX_LISTED = 50;
const MAX_TITLE_CHARS = 100;
const MAX_HIT_CHARS = 500;
const MAX_ROWS = 100;
const MAX_CELL_CHARS = 300;

const FAILURES: Partial<Record<LibraryIssueCode, string>> = {
  "not-found": "资料库里没有这份资料、这张表或这个位置。",
  "invalid-request":
    "条件用不了：核对表名和列名；at-least、at-most 要一个数字或日期（YYYY-MM-DD）。",
  "file-not-found": "找不到原文件，可能已经移动或删除。",
  "source-forbidden": "用户没有这份资料的阅读权限。",
  "source-restricted": "这份资料不允许复制和下载，读不到内容。",
};
const UNREADABLE = "这份资料现在打不开，不要反复试。告诉用户这一份没有读到。";

/** 资料库里的资料，只读。只要给模型看过内容，标题就列在计划卡片上。 */
export class LibrarySources {
  constructor(private readonly session: TaskSession) {}

  async search(words: readonly string[], maxChars: number): Promise<string> {
    const { catalog } = this.session.parts;
    const signal = this.session.soft;
    const points = await this.run(() =>
      catalog.searchPoints({ terms: words, match: "any", limit: MAX_HITS }),
    );
    const originals = await this.run(() =>
      catalog.searchOriginals({ terms: words, limit: MAX_HITS, signal }),
    );
    const { book } = this.session.memory;
    const lines: string[] = [];
    const shown = new Set<string>();
    let used = 0;
    const add = ({ id, title }: Pick<LibraryDocument, "id" | "title">, text: string): boolean => {
      const line = clipText(oneLine(text), MAX_HIT_CHARS);
      if (used + line.length > maxChars) return false;
      used += line.length;
      shown.add(id);
      lines.push(`[${book.addFound(id)}]《${clipText(oneLine(title), MAX_TITLE_CHARS)}》${line}`);
      return true;
    };
    const addContent = (document: Pick<LibraryDocument, "id" | "title">, text: string): void => {
      if (add(document, text)) book.sources.set(document.id, document.title);
    };
    for (const { document, point } of points.items) addContent(document, point.text);
    for (const { documentId, passages } of originals.hits) {
      const document = await this.run(() => catalog.getDocument(documentId));
      if (document) for (const { text } of passages) addContent(document, text);
    }
    // 用户常用名字提到一篇，内容里不一定有这几个字。
    for (const document of await this.titled(words))
      if (!shown.has(document.id)) add(document, "（标题符合，内容还没有看过）");
    if (lines.length === 0) return "资料库里没有找到。换几个说法再试，或者问用户。";
    return `${lines.join("\n")}\n要看上下文，用 read_document 打开，document 写方括号里的编号。`;
  }

  private async titled(words: readonly string[]): Promise<LibraryDocument[]> {
    const plain = (text: string) => text.normalize("NFKC").toLowerCase();
    const { items } = await this.run(() =>
      this.session.parts.catalog.listDocuments({ query: words.join(" "), limit: MAX_LISTED }),
    );
    return items
      .filter(({ title }) => words.some((word) => plain(title).includes(plain(word.trim()))))
      .slice(0, MAX_TITLES);
  }

  async read(document: OpenDocument, from: string | null, maxChars: number): Promise<string> {
    const { catalog } = this.session.parts;
    const section = await this.run((signal) =>
      catalog.readSection(
        { documentId: document.libraryId!, anchor: from, maxChars: Math.floor(maxChars * 0.8) },
        signal,
      ),
    );
    this.session.memory.book.sources.set(document.libraryId!, document.title);
    return [
      ...section.blocks.map(({ text }) => text),
      section.nextAnchor ? `（后面还有，接着读：from 写 ${section.nextAnchor}）` : "（读完了）",
      ...(section.incomplete ? ["（有读不出的部分，例如图片）"] : []),
    ].join("\n");
  }

  async rows(
    document: OpenDocument,
    input: { sheet: string | null; conditions: readonly GridCondition[] },
    maxChars: number,
  ): Promise<string> {
    const { catalog } = this.session.parts;
    const result = await this.run((signal) =>
      catalog.queryTable(
        {
          documentId: document.libraryId!,
          table: input.sheet,
          filters: input.conditions.flatMap(toFilters),
          limit: MAX_ROWS,
        },
        signal,
      ),
    );
    this.session.memory.book.sources.set(document.libraryId!, document.title);
    return tableText(result, maxChars);
  }

  private async run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = this.session.soft;
    try {
      return await untilAborted(task(signal), signal);
    } catch (error) {
      signal.throwIfAborted();
      const code = libraryErrorCode(error);
      if (code) throw new ToolInputError(FAILURES[code] ?? UNREADABLE);
      throw error;
    }
  }
}

function tableText(result: LibraryTableResult, maxChars: number): string {
  const { table, columns, matched, rowCount, truncated, unrecognized, blank } = result;
  const lines: string[] = [];
  let used = 0;
  for (const { cells } of result.rows) {
    const line = cells.map((cell) => clipText(oneLine(cell), MAX_CELL_CHARS)).join(" | ");
    if (lines.length > 0 && used + line.length > maxChars * 0.8) break;
    lines.push(line);
    used += line.length;
  }
  const others = result.tables.map(({ name }) => `“${name}”`);
  return [
    `表“${table}”：${rowCount} 行里符合的有 ${matched} 行${truncated ? "。这张表没有读全，不能当作总数" : ""}。`,
    ...(unrecognized + blank > 0
      ? [`另有 ${unrecognized} 行的日期或数字认不出来，${blank} 行没有填，都没有算进去。`]
      : []),
    ...(others.length > 0 ? [`还有别的表：${listText(others, "、", 400)}`] : []),
    columns.map(oneLine).join(" | "),
    ...lines,
    ...(lines.length < matched ? [`只列出前 ${lines.length} 行。`] : []),
  ].join("\n");
}
