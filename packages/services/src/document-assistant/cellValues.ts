import { type EditableKind, type EditColumnType, parseLibraryDate } from "@mcode/shared";
import type { EditValue } from "#src/connectors/editingData.js";
import type { GridColumn, GridSnapshot, LabeledRow } from "./gridSnapshot.js";

type Converted = { value: EditValue } | { expects: EditColumnType };

const TRUE_WORDS = new Set(["是", "true", "yes", "y", "1", "√", "✓", "勾选", "已勾选"]);
const FALSE_WORDS = new Set(["否", "false", "no", "n", "0", "×", "✗", "不勾选", "未勾选"]);
const ME = /^(?:我|本人|自己)$/u;
const SAME_PERSON = /^同\s*第?\s*(#?\d+(?:~\d+)?)\s*[行条]$/u;
const LINK = /https?:\/\/\S+/iu;

/**
 * 模型写的一段文字换成这一列要的值。能明确换算的才换（日期、百分数、带逗号的数），不能的说明要什么格式。
 * 空字符串是清空。
 */
export function toCellValue(
  text: string,
  column: GridColumn,
  source: { kind: EditableKind; snapshot: GridSnapshot; findRow(label: string): LabeledRow | null },
): Converted {
  const trimmed = text.trim();
  if (trimmed === "") return { value: { kind: "empty" } };
  // 只有在线表格的格子能写公式；其他地方以“=”开头的就是文字。
  if (source.kind === "sheet" && /^=\s*["A-Z(+-]/iu.test(trimmed))
    return { value: { kind: "formula", formula: trimmed } };
  switch (column.type) {
    case "text":
    case "other":
      return { value: { kind: "text", text } };
    case "number": {
      const value = toNumber(trimmed);
      return value === null ? { expects: "number" } : { value: { kind: "number", value } };
    }
    case "date": {
      const date = toDate(trimmed);
      return date === null ? { expects: "date" } : { value: { kind: "date", date } };
    }
    case "flag": {
      const word = trimmed.toLowerCase();
      if (TRUE_WORDS.has(word)) return { value: { kind: "flag", value: true } };
      return FALSE_WORDS.has(word)
        ? { value: { kind: "flag", value: false } }
        : { expects: "flag" };
    }
    case "option":
      return { value: { kind: "options", names: [trimmed] } };
    case "options":
      return { value: { kind: "options", names: optionNames(trimmed, column.options ?? []) } };
    case "people": {
      if (ME.test(trimmed)) return { value: { kind: "people", from: "me" } };
      const label = SAME_PERSON.exec(trimmed.normalize("NFKC"))?.[1];
      const row = label ? source.findRow(label) : null;
      return row
        ? { value: { kind: "people", from: { rowId: row.row.rowId, seen: row.row.mark } } }
        : { expects: "people" };
    }
    case "link": {
      const url = LINK.exec(trimmed)?.[0];
      if (!url) return { expects: "link" };
      return { value: { kind: "link", text: trimmed.replace(url, "").trim() || url, url } };
    }
  }
}

/** 选项的名字里可能本来就有顿号，整个对得上的不拆。 */
function optionNames(text: string, options: readonly string[]): string[] {
  if (options.includes(text)) return [text];
  const names = text.split(/[、,，;；\n]/u).map((name) => name.trim());
  return [...new Set(names.filter(Boolean))];
}

function toNumber(text: string): number | null {
  const plain = text.normalize("NFKC").replace(/[,\s¥￥$元]/gu, "");
  const match = /^([-+]?\d+(?:\.\d+)?)(%?)$/u.exec(plain);
  if (!match) return null;
  const value = Number(match[1]);
  // 12.3% 直接除以 100 会得到 0.12300000000000001。
  return match[2] ? Number((value / 100).toPrecision(15)) : value;
}

function toDate(text: string): string | null {
  const date = parseLibraryDate(text);
  if (!date || date.from !== date.to) return null;
  const time = /(\d{1,2})[:：](\d{2})/u.exec(text);
  if (!time) return date.from;
  const [hour, minute] = [Number(time[1]), Number(time[2])];
  if (hour > 23 || minute > 59 || /pm|下午|晚上/iu.test(text)) return null;
  return `${date.from} ${String(hour).padStart(2, "0")}:${time[2]}`;
}

/** 告诉模型这一列要怎么写。 */
export const VALUE_FORMATS: Readonly<Record<EditColumnType, string>> = {
  text: "文字",
  number: "数字，例如 1200.5 或 12%",
  date: "日期，写成 YYYY-MM-DD 或 YYYY-MM-DD HH:mm",
  flag: "是或否",
  option: "一个选项的名字",
  options: "选项的名字，几个用顿号隔开；会整个替换原来的",
  people: "只能写“本人”，或“同 12 行”照抄那一行的人；不能按姓名填",
  link: "网址，前面可以写显示的文字",
  other: "文字",
};
