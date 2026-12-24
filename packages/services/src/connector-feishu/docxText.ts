import { formatSheetDate } from "#src/connectors/driverKit.js";
import type { FeishuLabels } from "./labels.js";
import { markdownText } from "./markdownText.js";
import { fieldsOf, optionalText, platformChanged, textOf, type Fields } from "./payload.js";

export interface InlineContext {
  labels: FeishuLabels;
  /** open_id 换成姓名；查不到的没有。 */
  people: ReadonlyMap<string, string>;
}

export interface InlineText {
  markdown: string;
  /** 行内附件、查不到姓名的人等。 */
  unread: number;
}

/** 一段文字。样式里只保留删除线：划掉的规则和仍然有效的规则意思相反。 */
export function renderInline(
  elements: readonly Fields[],
  { labels, people }: InlineContext,
): InlineText {
  const runs: Array<{ text: string; struck: boolean }> = [];
  let unread = 0;
  for (const element of elements) {
    const known = INLINE_KEYS.find((key) => element[key]);
    const value = known ? fieldsOf(element[known]) : {};
    const push = (text: string) => runs.push({ text: markdownText(text), struck: isStruck(value) });
    switch (known) {
      case "text_run":
      case "equation":
        push(contentOf(value));
        break;
      case "mention_user": {
        const name = people.get(textOf(value.user_id));
        push(name ? labels.person(name) : labels.unknownPerson);
        if (!name) unread++;
        break;
      }
      case "mention_doc":
        push(optionalText(value.title) ?? decoded(textOf(value.url)));
        break;
      case "reminder":
        push(formatSheetDate(millisecondsOf(value.expire_time)));
        break;
      default:
        // 行内附件和平台自己也没有开放的内容。
        unread++;
    }
  }
  return { markdown: joinRuns(runs), unread };
}

const INLINE_KEYS = ["text_run", "mention_user", "mention_doc", "reminder", "equation"] as const;

export function mentionedPeople(elements: readonly Fields[]): string[] {
  return elements.flatMap(({ mention_user: person }) =>
    person ? [textOf(fieldsOf(person).user_id)] : [],
  );
}

/** 代码块里的原文，不做任何转换。 */
export function rawText(elements: readonly Fields[]): string {
  return elements.map(({ text_run: run }) => (run ? contentOf(fieldsOf(run)) : "")).join("");
}

/** 相邻的删除线合在一起，否则 ~~甲~~~~乙~~ 会被读成别的意思；空白不能紧挨着标记。 */
function joinRuns(runs: ReadonlyArray<{ text: string; struck: boolean }>): string {
  let markdown = "";
  let struck = "";
  const flush = () => {
    const text = struck.trim();
    const start = struck.length - struck.trimStart().length;
    markdown += text
      ? `${struck.slice(0, start)}~~${text}~~${struck.slice(start + text.length)}`
      : struck;
    struck = "";
  };
  for (const run of runs) {
    if (run.struck) {
      struck += run.text;
      continue;
    }
    flush();
    markdown += run.text;
  }
  flush();
  return markdown;
}

function isStruck(value: Fields): boolean {
  const style = value.text_element_style;
  return typeof style === "object" && style !== null && "strikethrough" in style
    ? style.strikethrough === true
    : false;
}

export function contentOf(value: Fields): string {
  if (typeof value.content === "string") return value.content;
  throw platformChanged();
}

/** 毫秒时间，有的接口写成字符串。 */
export function millisecondsOf(value: unknown): number {
  const milliseconds = typeof value === "string" && value ? Number(value) : value;
  if (typeof milliseconds === "number" && Number.isFinite(milliseconds)) return milliseconds;
  throw platformChanged();
}

/** 平台给出的链接整段编过码。 */
export function decoded(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}
