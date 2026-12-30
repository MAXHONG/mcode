import {
  type AssistantUnreadReason,
  type LibraryDocument,
  LibraryError,
  libraryErrorCode,
  type LibraryIssueCode,
} from "@mcode/shared";
import type { LibraryTableResult } from "#src/library/catalog.js";
import { untilAborted } from "./abort.js";
import type { OpenDocument } from "./documentBook.js";
import { GRANT_BUTTON, ungrantedText } from "./documentProblem.js";
import { type GridCondition, toFilters } from "./gridSnapshot.js";
import { sizeOf, WHOLE_PART } from "./readingRecord.js";
import { clipText, listText, oneLine } from "./resultText.js";
import type { TaskSession } from "./taskSession.js";
import { isComputed, totalsText, type TotalsWanted } from "./tableTotals.js";
import { userWords } from "./threadStore.js";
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
  "source-not-authorized":
    "没有读：用户的账号缺少读它要的授权，或者公司的管理员没有开通，这里没有按钮可以补。不要再试，照实告诉用户这一篇没有读，可以到 设置 › 连接 里看看这个账号，或者问管理员。",
  "source-unsupported": "这种资料读不出内容，不要再试。告诉用户这一份没有读到，可以自己打开看。",
  "source-disabled":
    "带来这份资料的连接器现在没有运行，读不到原文，不要再试。告诉用户到 设置 › 连接 里看看原因。",
  "source-signed-out":
    "这份资料所在的账号没有登录，或者带来它的插件卸载了，读不到原文，不要再试。告诉用户重新登录以后才能读；插件卸载了的，要先重新安装。",
};
const UNREADABLE = "这份资料现在打不开，不要反复试。告诉用户这一份没有读到。";

const UNREAD_REASONS: Partial<Record<LibraryIssueCode, AssistantUnreadReason>> = {
  "source-forbidden": "no-access",
  "source-restricted": "restricted",
  "source-not-authorized": "not-enabled",
  "source-signed-out": "signed-out",
  "source-disabled": "connector-stopped",
  "source-unsupported": "unsupported",
  "file-not-found": "removed",
  "source-removed": "removed",
  "file-too-large": "too-large",
};

/** 正文的一行，或表格的一行；表格的行带着是哪张表。 */
export interface SourceLine {
  section: string | null;
  text: string;
}

/** 资料库里的资料，只读。只要给模型看过内容，标题就列在计划卡片上。 */
export class LibrarySources {
  private readonly contents = new Map<number, Promise<SourceLine[]>>();

  constructor(private readonly session: TaskSession) {}

  async search(words: readonly string[], maxChars: number): Promise<string> {
    const { catalog } = this.session.parts;
    const signal = this.session.soft;
    const points = await this.run(() =>
      catalog.searchPoints({ terms: words, match: "any", limit: MAX_HITS }),
    );
    const platformTerms = await this.saidByUser(words);
    const originals = await this.run(() =>
      catalog.searchOriginals({ terms: words, platformTerms, limit: MAX_HITS, signal }),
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
    const { documents, unauthorized, grantable } = await this.titled(words);
    for (const document of documents)
      if (!shown.has(document.id)) add(document, "（标题符合，内容还没有看过）");
    const refused = refusedText(grantable, unauthorized - grantable);
    if (lines.length === 0)
      return `资料库里没有找到${refused ? "能读的" : ""}。换几个说法再试，或者问用户。${refused}`;
    return `${lines.join("\n")}\n要看上下文，用 read_document 打开，document 写方括号里的编号。${refused}`;
  }

  /** 只有用户自己说过的词才发给平台搜索：别的可能是模型从正在改的文档里看来的。 */
  private async saidByUser(words: readonly string[]): Promise<string[]> {
    const said = plain(await this.session.read((db, task) => userWords(db, task.thread_id)));
    return words.filter((word) => said.includes(plain(word.trim())));
  }

  private async titled(
    words: readonly string[],
  ): Promise<{ documents: LibraryDocument[]; unauthorized: number; grantable: number }> {
    const { items, unauthorized, grantable } = await this.run(() =>
      this.session.parts.catalog.listDocuments({ query: words.join(" "), limit: MAX_LISTED }),
    );
    const documents = items
      .filter(({ title }) => words.some((word) => plain(title).includes(plain(word.trim()))))
      .slice(0, MAX_TITLES);
    return { documents, unauthorized, grantable };
  }

  async read(document: OpenDocument, from: string | null, maxChars: number): Promise<string> {
    const { catalog } = this.session.parts;
    const { book, record } = this.session.memory;
    await this.lines(document);
    const section = await this.run((signal) =>
      catalog.readSection(
        { documentId: document.libraryId!, anchor: from, maxChars: Math.floor(maxChars * 0.8) },
        signal,
      ),
    );
    book.sources.set(document.libraryId!, document.title);
    record.give({
      document: document.number,
      part: WHOLE_PART,
      keys: section.blocks.flatMap(({ text }) => text.split("\n")),
      counted: false,
    });
    return [
      ...section.blocks.map(({ text }) => text),
      section.nextAnchor ? `（后面还有，接着读：from 写 ${section.nextAnchor}）` : "（读完了）",
      ...(section.incomplete ? ["（有读不出的部分，例如图片）"] : []),
    ].join("\n");
  }

  /**
   * 整份内容，一行一条，同时记下一共有多少。给 AI 看过哪些也按行对：两行完全一样时，看过一行就算都看过。
   */
  lines(document: OpenDocument): Promise<SourceLine[]> {
    const known = this.contents.get(document.number);
    if (known) return known;
    const loading = this.loadLines(document);
    this.contents.set(document.number, loading);
    loading.catch(() => this.contents.delete(document.number));
    return loading;
  }

  private async loadLines({ number, libraryId }: OpenDocument): Promise<SourceLine[]> {
    const { catalog } = this.session.parts;
    const { record } = this.session.memory;
    try {
      const { blocks, incomplete } = await this.run((signal) =>
        catalog.readSection({ documentId: libraryId!, maxChars: Number.MAX_SAFE_INTEGER }, signal),
      );
      const lines = blocks.flatMap(({ section, text }) =>
        text.split("\n").map((line) => ({ section, text: line })),
      );
      record.load(number, "chars", WHOLE_PART, {
        grid: null,
        entries: lines.flatMap(({ text }) =>
          sizeOf(text) > 0 ? [{ key: text, size: sizeOf(text), spot: null }] : [],
        ),
        unread: incomplete ? 1 : 0,
        problem: null,
      });
      return lines;
    } catch (error) {
      if (error instanceof SourceUnreadable)
        record.fail(number, "chars", error.reason, error.grant);
      throw error;
    }
  }

  async rows(
    document: OpenDocument,
    input: { sheet: string | null; conditions: readonly GridCondition[]; totals: TotalsWanted },
    maxChars: number,
  ): Promise<string> {
    const { catalog } = this.session.parts;
    const lines = await this.lines(document);
    const result = await this.run((signal) =>
      catalog.queryTable(
        {
          documentId: document.libraryId!,
          table: input.sheet,
          filters: input.conditions.flatMap(toFilters),
          ...input.totals,
          limit: MAX_ROWS,
        },
        signal,
      ),
    );
    const { book, record } = this.session.memory;
    book.sources.set(document.libraryId!, document.title);
    const isOnly = result.tables.length === 0;
    if (isComputed(input.conditions, input.totals))
      record.give({
        document: document.number,
        part: WHOLE_PART,
        keys: lines.flatMap(({ section, text }) =>
          isOnly || section === result.table ? [text] : [],
        ),
        counted: true,
      });
    return tableText(result, maxChars);
  }

  private async run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = this.session.soft;
    try {
      return await untilAborted(task(signal), signal);
    } catch (error) {
      signal.throwIfAborted();
      const code = libraryErrorCode(error);
      const grant = error instanceof LibraryError ? error.detail : undefined;
      if (code === "source-not-authorized" && grant)
        throw new SourceUnreadable(
          ungrantedText("这份资料", GRANT_BUTTON),
          "not-authorized",
          grant,
        );
      if (code)
        throw new SourceUnreadable(FAILURES[code] ?? UNREADABLE, UNREAD_REASONS[code] ?? "failed");
      throw error;
    }
  }
}

const plain = (text: string) => text.normalize("NFKC").toLowerCase();

/** 标题符合、但因为授权没有列出来的。用户自己能补的才说怎么补，其余的不能保证有按钮。 */
function refusedText(grantable: number, others: number): string {
  const lines = [
    ...(grantable > 0
      ? [
          `另有 ${grantable} 份在线文档的标题符合，但用户还没有授权 Mcode 读这一类文档，没有列出来。告诉用户：打开那一篇再问，就能授权；打开以后有“这次也参考它”的，先点一下它。`,
        ]
      : []),
    ...(others > 0
      ? [
          `另有 ${others} 份在线文档的标题符合，但账号缺少授权，或者公司的管理员没有开通，没有列出来。告诉用户可以到 设置 › 连接 里看看这个账号，或者问管理员。`,
        ]
      : []),
  ];
  return lines.length > 0 ? `\n${lines.join("\n")}\n不要说成没有权限，也不要说没有这些文档。` : "";
}

class SourceUnreadable extends ToolInputError {
  constructor(
    message: string,
    readonly reason: AssistantUnreadReason,
    readonly grant: string | null = null,
  ) {
    super(message);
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
  const totals = totalsText(result);
  return [
    `表“${table}”：${rowCount} 行里符合的有 ${matched} 行${truncated ? "。这张表没有读全，不能当作总数" : ""}。`,
    ...(unrecognized + blank > 0
      ? [`另有 ${unrecognized} 行的日期或数字认不出来，${blank} 行没有填，都没有算进去。`]
      : []),
    ...(totals ? [totals] : []),
    ...(others.length > 0 ? [`还有别的表：${listText(others, "、", 400)}`] : []),
    columns.map(oneLine).join(" | "),
    ...lines,
    ...(lines.length < matched ? [`只列出前 ${lines.length} 行。`] : []),
  ].join("\n");
}
