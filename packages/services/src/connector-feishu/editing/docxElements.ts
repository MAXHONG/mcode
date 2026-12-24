import { formatSheetDate } from "#src/connectors/driverKit.js";
import { contentOf, decoded, millisecondsOf, type InlineContext } from "../docxText.js";
import {
  fieldsOf,
  listOf,
  optionalText,
  platformChanged,
  textOf,
  type Fields,
} from "../payload.js";
import { digestOf } from "./operation.js";

/**
 * 一段文字由几截组成。run 是普通文字；whole 是 @ 人、@ 文档、日期、公式，只能整个留下或整个去掉；
 * fixed 是行内附件和平台没有开放的内容，带着它的那一段不能改。
 */
export interface Piece {
  kind: "run" | "whole" | "fixed";
  /** 平台的字段名，例如 text_run。 */
  key: string;
  value: Fields;
  text: string;
}

export function readPieces(elements: readonly Fields[], names: InlineContext): Piece[] {
  return elements.map((element) => {
    const [key, ...rest] = Object.keys(element);
    if (key === undefined || rest.length > 0) throw platformChanged();
    const value = fieldsOf(element[key]);
    if (key === "text_run") return { kind: "run", key, value, text: contentOf(value) };
    const text = wholeText(key, value, names);
    // 没有文字的一截对不上位置，也就保不住它。
    return { kind: text ? "whole" : "fixed", key, value, text: text ?? "" };
  });
}

function wholeText(key: string, value: Fields, { labels, people }: InlineContext): string | null {
  switch (key) {
    case "mention_user": {
      const name = people.get(textOf(value.user_id));
      return name ? labels.person(name) : labels.unknownPerson;
    }
    case "mention_doc":
      return optionalText(value.title) ?? decoded(textOf(value.url));
    case "reminder":
      return formatSheetDate(millisecondsOf(value.expire_time));
    case "equation":
      return contentOf(value);
    default:
      return null;
  }
}

export function plainText(pieces: readonly Piece[]): string {
  return pieces.map(({ text }) => text).join("");
}

export function isRewritable(pieces: readonly Piece[]): boolean {
  return pieces.every(({ kind }) => kind !== "fixed");
}

/** 文字和 @、公式等是什么，不看样式、链接和评论；平台把相同样式的文字合并、拆开都不影响。 */
export function contentMark(elements: readonly Fields[]): string {
  const parts: unknown[] = [];
  let text = "";
  for (const element of elements) {
    const [key = "", value] = Object.entries(element)[0] ?? [];
    const fields = fieldsOf(value);
    if (key === "text_run") {
      text += contentOf(fields);
      continue;
    }
    if (text) parts.push(text);
    text = "";
    parts.push([key, identityOf(key, fields)]);
  }
  return digestOf(text ? [...parts, text] : parts);
}

function identityOf(key: string, value: Fields): unknown {
  switch (key) {
    case "mention_user":
      return textOf(value.user_id);
    case "mention_doc":
      return optionalText(value.token) ?? textOf(value.url);
    case "reminder":
      return String(value.expire_time);
    case "equation":
      return contentOf(value);
    default:
      return value;
  }
}

/** 样式也一样。平台会补上默认值、合并相邻的文字，比之前先抹平。 */
export function sameLook(left: readonly Fields[], right: readonly Fields[]): boolean {
  const look = (elements: readonly Fields[]) =>
    digestOf(
      merged(
        elements.map((element) => {
          const [key = "", value] = Object.entries(element)[0] ?? [];
          const { title: _, text_element_style: style, ...rest } = fieldsOf(value);
          const { comment_ids: _ids, ...looks } = fieldsOf(style ?? {});
          const set = Object.entries(looks).filter(([, on]) => on !== false && on !== null);
          return { [key]: { ...rest, text_element_style: Object.fromEntries(set) } };
        }),
      ),
    );
  return look(left) === look(right);
}

/** 整段换成 text：没有动到的文字、样式、链接、评论和 @ 都留着，只有不同的那一截是新的。 */
export function rewrite(pieces: readonly Piece[], text: string): Fields[] {
  const result: Fields[] = [];
  let runs: Fields[] = [];
  let from = 0;
  for (const { kind, key, value, text: shown } of pieces) {
    if (kind === "run") {
      runs.push(value);
      continue;
    }
    const at = text.indexOf(shown, from);
    if (at < 0) continue;
    result.push(...rewriteRuns(runs, text.slice(from, at)), { [key]: value });
    runs = [];
    from = at + shown.length;
  }
  return merged([...result, ...rewriteRuns(runs, text.slice(from))]);
}

function rewriteRuns(runs: readonly Fields[], text: string): Fields[] {
  const before = runs.flatMap((run) => [...contentOf(run)].map((char) => ({ char, run })));
  const after = [...text];
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head]!.char === after[head]) head++;
  let tail = 0;
  while (tail < shortest - head && before.at(-1 - tail)!.char === after.at(-1 - tail)) tail++;

  const kept = ({ char, run }: (typeof before)[number]) => runOf(char, styleOf(run));
  const replaced = before.slice(head, before.length - tail);
  const middle = after.slice(head, after.length - tail).join("");
  const style = newStyle(before[head - 1]?.run, replaced, before[head]?.run);
  return [
    ...before.slice(0, head).map(kept),
    ...(middle ? [runOf(middle, style)] : []),
    ...before.slice(before.length - tail).map(kept),
  ];
}

/** 新文字的样式跟着被它换掉的；凭空插进去的跟着前一个字，但不能把旁边的链接和评论拖长。 */
function newStyle(
  previous: Fields | undefined,
  replaced: ReadonlyArray<{ run: Fields }>,
  next: Fields | undefined,
): Fields {
  const [first] = replaced;
  const inside = first ? replaced.every(({ run }) => run === first.run) : previous === next;
  const source = first?.run ?? previous ?? next;
  const style = source ? styleOf(source) : {};
  if (inside) return style;
  const { link: _, comment_ids: _ids, ...plain } = style;
  return plain;
}

function merged(elements: readonly Fields[]): Fields[] {
  const result: Fields[] = [];
  for (const element of elements) {
    const last = result.at(-1)?.text_run;
    const run = element.text_run;
    if (last && run && digestOf(styleOf(fieldsOf(last))) === digestOf(styleOf(fieldsOf(run)))) {
      const content = contentOf(fieldsOf(last)) + contentOf(fieldsOf(run));
      result[result.length - 1] = runOf(content, styleOf(fieldsOf(run)));
    } else {
      result.push(element);
    }
  }
  return result;
}

export function runOf(content: string, style: Fields = {}): Fields {
  return { text_run: { content, text_element_style: style } };
}

/** 平台要的写法：不能一项都没有，也不收只读的标题。comments 是这一块现在还有的评论，别的不能带。 */
export function toWrite(elements: readonly Fields[], comments: ReadonlySet<string>): Fields[] {
  if (elements.length === 0) return [runOf("")];
  return elements.map((element) => {
    const [key = "", value] = Object.entries(element)[0] ?? [];
    const { title: _, ...rest } = fieldsOf(value);
    const { comment_ids: _ids, ...style } = styleOf(rest);
    const ids = commentIdsOf(element).filter((id) => comments.has(id));
    return {
      [key]: {
        ...rest,
        text_element_style: ids.length > 0 ? { ...style, comment_ids: ids } : style,
      },
    };
  });
}

/** 这一小截上有哪几条划词评论。 */
export function commentIdsOf(element: Fields): string[] {
  const [value] = Object.values(element);
  return listOf(styleOf(fieldsOf(value)).comment_ids ?? []).map(textOf);
}

function styleOf(value: Fields): Fields {
  return fieldsOf(value.text_element_style ?? {});
}
