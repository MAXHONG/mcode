import { lexer, type Token, type Tokens } from "marked";
import { parse as parseYaml } from "yaml";
import type { ParsedDocument } from "../contract.js";
import { lineAnchor } from "../anchors.js";
import { DocumentBuilder } from "../documentBuilder.js";
import { cleanText, singleLine } from "../textTools.js";
import { appendHtmlFragment, decodeEntities, htmlFragmentText } from "./html.js";

const MAX_FRONT_MATTER_CHARS = 16_384;
const MAX_LIST_CHARS = 2_000;

interface FrontMatter {
  title: string | null;
  /** 去掉分隔线后的原文，日期、部门等信息常写在这里。 */
  body: string;
  /** 包含两条分隔线在内的字符数和行数。 */
  length: number;
  lines: number;
}

/** 开头的 `---` 元信息会被 Markdown 语法当成分隔线和二级标题，要先取出来。 */
function readFrontMatter(text: string): FrontMatter | null {
  const match = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/u.exec(text);
  if (!match || match[0].length > MAX_FRONT_MATTER_CHARS) return null;
  let value: unknown;
  try {
    value = parseYaml(match[1]!);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const title = (value as { title?: unknown }).title;
  return {
    title: typeof title === "string" ? title : null,
    body: match[1]!,
    length: match[0].length,
    lines: match[0].split("\n").length - 1,
  };
}

function inlineText(tokens: readonly Token[] | undefined): string {
  return (tokens ?? [])
    .map((token) => {
      switch (token.type) {
        case "br":
          return "\n";
        case "codespan":
        case "escape":
          return (token as Tokens.Codespan).text;
        case "image":
          return decodeEntities((token as Tokens.Image).text);
        case "html":
          return /^<br\b/iu.test(token.raw) ? "\n" : "";
        case "del":
          return `~~${inlineText((token as Tokens.Del).tokens)}~~`;
        default: {
          const { tokens: children, text = "" } = token as Tokens.Text;
          return children ? inlineText(children) : decodeEntities(text);
        }
      }
    })
    .join("");
}

/** 单元格里没有转义的竖线会多分出几格，语法规定直接丢弃；这里并回最后一格。 */
function excessCells(rawRow: string, columns: number): string {
  const cells = rawRow
    .trim()
    .replace(/^\||(?<!\\)\|$/gu, "")
    .split(/(?<!\\)\|/u);
  return cells.length > columns ? `|${cells.slice(columns).join("|")}`.trimEnd() : "";
}

function tableCells(table: Tokens.Table): { columns: string[]; rows: string[][] } {
  const texts = (cells: Tokens.TableCell[]) =>
    cells.map((cell) => cleanText(inlineText(cell.tokens)).trim());
  const rawRows = table.raw.trim().split("\n").slice(2);
  const rows = table.rows.map((row, index) => {
    const cells = texts(row);
    const excess = excessCells(rawRows[index] ?? "", table.header.length);
    return excess ? [...cells.slice(0, -1), cells.at(-1)! + excess] : cells;
  });
  return { columns: texts(table.header), rows };
}

/**
 * `[^1]: 内容` 和 `[注]: 内容` 会被当成链接定义而不显示。
 * 真正的链接定义不是正文；其余的写出来，脚注里常有例外情况。
 */
function definitionText(token: Tokens.Def): string {
  const isLink = /^(?:[a-z][a-z\d+.-]*:|[/#.<]|www\.|[\w-]+\.[a-z]{2,}(?:[/?#]|$))/iu.test(
    token.href,
  );
  return isLink && !token.raw.trimStart().startsWith("[^") ? "" : token.raw.trim();
}

/** 列表项、引用里的块级内容，写成可读文字。 */
function nestedText(tokens: readonly Token[], indent = ""): string {
  const parts = tokens.map((token) => {
    switch (token.type) {
      case "space":
      case "hr":
        return "";
      case "def":
        return definitionText(token as Tokens.Def);
      case "html":
        return (token as Tokens.HTML).block ? htmlFragmentText(token.raw) : inlineText([token]);
      case "list":
        return (token as Tokens.List).items
          .map((item, index) => listItemText(token as Tokens.List, item, index))
          .join("\n");
      case "table": {
        const { columns, rows } = tableCells(token as Tokens.Table);
        return [columns, ...rows].map((row) => row.join(" | ")).join("\n");
      }
      case "code":
        return (token as Tokens.Code).text;
      case "blockquote":
        return nestedText((token as Tokens.Blockquote).tokens);
      default:
        return inlineText([token]).trim();
    }
  });
  return parts
    .filter(Boolean)
    .join("\n")
    .split("\n")
    .map((line, index) => (index === 0 ? line : indent + line))
    .join("\n");
}

function listItemText(list: Tokens.List, item: Tokens.ListItem, index: number): string {
  const marker = list.ordered ? `${Number(list.start || 1) + index}.` : "-";
  const check = item.task ? (item.checked ? "[x] " : "[ ] ") : "";
  return `${marker} ${check}${nestedText(item.tokens, "  ")}`;
}

function appendList(builder: DocumentBuilder, list: Tokens.List, startLine: number): void {
  let line = startLine;
  let from = startLine;
  let lines: string[] = [];
  let size = 0;
  let to = startLine;
  const flush = () => {
    if (lines.length > 0) builder.text(lineAnchor(from, to), lines.join("\n"), "list");
    lines = [];
    size = 0;
  };
  list.items.forEach((item, index) => {
    const text = listItemText(list, item, index);
    if (size + text.length > MAX_LIST_CHARS) flush();
    if (lines.length === 0) from = line;
    lines.push(text);
    size += text.length;
    to = line + item.raw.trimEnd().split("\n").length - 1;
    line += item.raw.split("\n").length - 1;
  });
  flush();
}

function appendTable(builder: DocumentBuilder, table: Tokens.Table, line: number): void {
  const { columns, rows } = tableCells(table);
  // 表头和分隔行各占一行，数据行每行一条。
  const rowLine = (index: number) => line + 2 + index;
  builder.table({
    columns: columns.map((name, index) => singleLine(name) || `列${index + 1}`),
    rows: rows.map((cells, index) => ({ anchor: lineAnchor(rowLine(index)), cells })),
    blockAnchor: (first, last) =>
      lineAnchor(first <= 0 ? line : rowLine(first), last < 0 ? line : rowLine(last)),
  });
}

function appendToken(builder: DocumentBuilder, token: Token, line: number): void {
  const lines = token.raw.trimEnd().split("\n").length;
  const anchor = lineAnchor(line, line + lines - 1);
  switch (token.type) {
    case "space":
    case "hr":
      return;
    case "heading":
      builder.heading(anchor, (token as Tokens.Heading).depth, inlineText([token]));
      return;
    case "list":
      appendList(builder, token as Tokens.List, line);
      return;
    case "table":
      appendTable(builder, token as Tokens.Table, line);
      return;
    case "html":
      appendHtmlFragment(builder, token.raw, line);
      return;
    default:
      builder.text(anchor, nestedText([token]));
  }
}

export function parseMarkdownDocument(rawText: string): ParsedDocument {
  const text = cleanText(rawText);
  const frontMatter = readFrontMatter(text);
  const builder = new DocumentBuilder();
  let line = 1;
  if (frontMatter) {
    builder.text(lineAnchor(1, frontMatter.lines), frontMatter.body);
    line += frontMatter.lines;
  }
  for (const token of lexer(text.slice(frontMatter?.length ?? 0))) {
    appendToken(builder, token, line);
    line += token.raw.split("\n").length - 1;
  }
  return builder.finish("markdown", frontMatter?.title ?? null);
}
