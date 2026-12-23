import { BLOCK, elementsOf, textFieldOf, type DocxBlock } from "./docxBlocks.js";
import { rawText, renderInline, type InlineContext } from "./docxText.js";
import {
  LINE_BREAK,
  markdownCode,
  markdownParagraph,
  markdownText,
  mergedTable,
  type CellRange,
} from "./markdownText.js";
import { countOf, fieldsOf, listOf, optionalText, platformChanged } from "./payload.js";
import { tokenOf } from "./remoteIds.js";

/** 嵌在文档里的电子表格或多维表格，已经写成 Markdown。 */
export interface EmbeddedTable {
  blocks: readonly string[];
  unread: number;
}

export interface DocxContent extends InlineContext {
  rootId: string;
  blocks: ReadonlyMap<string, DocxBlock>;
  /** 键是块 id；读不到的没有。 */
  tables: ReadonlyMap<string, EmbeddedTable>;
  /** 引用同步块的 id 换成源文档里的那些块；读不到的没有。 */
  references: ReadonlyMap<string, readonly string[]>;
}

/** 一段内容；相邻的同类列表项之间不能空行，否则会拆成好几个列表。 */
interface Piece {
  text: string;
  list?: "bullet" | "ordered";
}

/** 这些块只是容器，内容都在下级块里。 */
const CONTAINERS: ReadonlySet<number> = new Set([
  BLOCK.callout,
  BLOCK.grid,
  BLOCK.gridColumn,
  BLOCK.view,
  BLOCK.quoteContainer,
  BLOCK.okr,
  BLOCK.agenda,
  BLOCK.agendaItem,
  BLOCK.agendaContent,
]);

/** 不带内容的块：分隔线，以及由目录自动生成的列表。 */
const IGNORED: ReadonlySet<number> = new Set([BLOCK.divider, BLOCK.wikiCatalog, BLOCK.subPages]);

/** 把块拼成标准 Markdown。读不出文字的图片、附件、画板等只计数，由调用方如实说明。 */
export function renderDocx(content: DocxContent): { markdown: string; unreadParts: number } {
  const renderer = new DocxRenderer(content);
  const root = content.blocks.get(content.rootId);
  if (root?.type !== BLOCK.page) throw platformChanged();
  const markdown = joinPieces(renderer.render(root.children));
  return { markdown, unreadParts: renderer.unread };
}

class DocxRenderer {
  unread = 0;
  /** 列表项和单元格里放不下表格（会被读成普通文字），先收着，等外层结束后单独成段。 */
  private deferred: string[] | null = null;
  /** 单元格里只能有行内内容，标题、引用和代码都只留文字。 */
  private inCell = false;
  /** 正在展开的块；同步块互相引用时不能无限展开。 */
  private readonly open = new Set<string>();

  constructor(private readonly content: DocxContent) {}

  render(ids: readonly string[]): Piece[] {
    const pieces: Piece[] = [];
    let number = 0;
    let mark = ".";
    for (const id of ids) {
      const block = this.content.blocks.get(id);
      if (!block || this.open.has(id)) {
        // 边读边改时可能少了几个块，也算没读出来的部分。
        this.unread++;
        continue;
      }
      const next = block.type === BLOCK.ordered ? sequenceOf(block, number) : 0;
      // Markdown 只认一个列表的起始编号，后面依次加一；编号跳开时换一种写法，另起一个列表。
      if (number > 0 && next > 0 && next !== number + 1) mark = mark === "." ? ")" : ".";
      number = next;
      this.open.add(id);
      pieces.push(...this.renderBlock(block, `${number}${mark} `));
      this.open.delete(id);
    }
    return pieces;
  }

  private renderBlock(block: DocxBlock, orderedMarker: string): Piece[] {
    const { type, fields, children } = block;
    if (type >= BLOCK.heading1 && type <= BLOCK.heading9) {
      const text = this.inline(block).replace(LINE_BREAK, " ").trim();
      const marks = this.inCell ? "" : `${"#".repeat(Math.min(6, type - BLOCK.heading1 + 1))} `;
      return [...(text ? [{ text: marks + text }] : []), ...this.render(children)];
    }
    if (CONTAINERS.has(type)) return this.render(children);
    if (IGNORED.has(type)) return [];
    switch (type) {
      case BLOCK.text:
      case BLOCK.syncedSource:
      case BLOCK.agendaTitle:
        return [...this.paragraph(this.inline(block)), ...this.render(children)];
      case BLOCK.objective:
      case BLOCK.keyResult: {
        const { objective, keyResult } = this.content.labels;
        const label = type === BLOCK.objective ? objective : keyResult;
        const text = this.inline(block);
        return [...this.paragraph(text && label + text), ...this.render(children)];
      }
      case BLOCK.quote: {
        const mark = this.inCell ? "" : "> ";
        const quoted = this.paragraph(this.inline(block)).map(({ text }) => ({
          text: mark + text,
        }));
        return [...quoted, ...this.render(children)];
      }
      case BLOCK.code: {
        const code = rawText(elementsOf(textFieldOf(block)!));
        if (!code.trim()) return [];
        return [{ text: this.inCell ? markdownText(code) : markdownCode(code) }];
      }
      case BLOCK.bullet:
        return this.listItem(block, "- ", "bullet");
      case BLOCK.ordered:
        return this.listItem(block, orderedMarker, "ordered");
      case BLOCK.todo: {
        const style = fieldsOf(textFieldOf(block)!.style ?? {});
        return this.listItem(block, style.done === true ? "- [x] " : "- [ ] ", "bullet");
      }
      case BLOCK.table:
        return this.nested(() => this.table(block));
      case BLOCK.sheet:
      case BLOCK.bitable: {
        const table = this.content.tables.get(block.id);
        this.unread += table?.unread ?? 1;
        return this.nested(() => (table?.blocks ?? []).map((text) => ({ text })));
      }
      case BLOCK.syncedReference: {
        const source = this.content.references.get(block.id);
        if (source) return this.render(source);
        this.unread++;
        return [];
      }
      case BLOCK.image: {
        this.unread++;
        const caption = fieldsOf(fieldsOf(fields.image).caption ?? {});
        return this.paragraph(markdownText(optionalText(caption.content) ?? ""));
      }
      case BLOCK.file: {
        this.unread++;
        const name = optionalText(fieldsOf(fields.file).name) ?? "";
        return this.paragraph(markdownText(name && this.content.labels.attachment(name)));
      }
      default:
        // 画板、流程图、任务、第三方组件，以及以后新增的类型。
        this.unread++;
        return this.render(children);
    }
  }

  private inline(block: DocxBlock): string {
    const field = textFieldOf(block);
    if (!field) throw platformChanged();
    const { markdown, unread } = renderInline(elementsOf(field), this.content);
    this.unread += unread;
    return markdown;
  }

  private paragraph(markdown: string): Piece[] {
    const text = this.inCell ? markdown.trim() : markdownParagraph(markdown);
    return text ? [{ text }] : [];
  }

  private listItem(block: DocxBlock, marker: string, list: "bullet" | "ordered"): Piece[] {
    const pieces = this.collect(() => {
      const own = this.paragraph(this.inline(block));
      return joinPieces([...own, ...this.render(block.children)], own.length > 0);
    });
    const [body, after] = pieces;
    if (!body) return after;
    // 续行要缩进到正文的位置才算在这一项里；待办的方框属于正文。
    const indent = " ".repeat(marker.replace(/\[.\] $/u, "").length);
    const text = marker + body.replace(/\n(?=.)/gu, `\n${indent}`);
    return [{ text, list }, ...after];
  }

  /** 单独成段的内容；正在列表项或单元格里时推迟到外面。 */
  private nested(render: () => Piece[]): Piece[] {
    if (!this.deferred) return render();
    this.deferred.push(...render().map(({ text }) => text));
    return [];
  }

  /** 收集一个列表项或一张表格里推迟的内容；只有最外层负责放出来。 */
  private collect(render: () => string): [string, Piece[]] {
    if (this.deferred) return [render(), []];
    this.deferred = [];
    const body = render();
    const after = this.deferred.map((text) => ({ text }));
    this.deferred = null;
    return [body, after];
  }

  private table(block: DocxBlock): Piece[] {
    const { cells, property } = fieldsOf(block.fields.table);
    const { row_size: height, column_size: width, merge_info: spans } = fieldsOf(property);
    const ids = listOf(cells ?? []).map(tokenOf);
    const columns = countOf(width);
    if (columns === 0 || ids.length !== countOf(height) * columns) throw platformChanged();
    const merges = listOf(spans ?? []).flatMap((span, index): CellRange[] => {
      const { row_span: down, col_span: across } = fieldsOf(span);
      const [rowSpan, columnSpan] = [countOf(down ?? 1), countOf(across ?? 1)];
      if (rowSpan <= 1 && columnSpan <= 1) return [];
      const [top, left] = [Math.floor(index / columns), index % columns];
      const bottom = top + Math.max(1, rowSpan) - 1;
      return [{ top, bottom, left, right: left + Math.max(1, columnSpan) - 1 }];
    });
    let rows: string[][] = [];
    const [, after] = this.collect(() => {
      const texts = ids.map((id) => this.cell(id));
      rows = Array.from({ length: ids.length / columns }, (_, row) =>
        texts.slice(row * columns, (row + 1) * columns),
      );
      return "";
    });
    return [...mergedTable(rows, merges).map((text) => ({ text })), ...after];
  }

  private cell(id: string): string {
    const block = this.content.blocks.get(id);
    if (!block) {
      this.unread++;
      return "";
    }
    this.inCell = true;
    const lines = this.render(block.children).map(({ text }) => text);
    this.inCell = false;
    return lines.join("\n");
  }
}

/** “auto”接着上一项往下数。 */
function sequenceOf(block: DocxBlock, previous: number): number {
  const style = fieldsOf(textFieldOf(block)!.style ?? {});
  const sequence = optionalText(style.sequence);
  return sequence && /^\d{1,6}$/u.test(sequence) ? Number(sequence) : previous + 1;
}

/** tight：第一段是列表项自己的文字，下级列表紧跟在它后面。 */
function joinPieces(pieces: readonly Piece[], tight = false): string {
  return pieces
    .map(({ text, list }, index) => {
      if (index === 0) return text;
      const previous = pieces[index - 1]!;
      const sameList = list !== undefined && previous.list === list;
      const childList = tight && index === 1 && list !== undefined;
      return (sameList || childList ? "\n" : "\n\n") + text;
    })
    .join("");
}
