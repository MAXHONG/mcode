import { formatSheetDate } from "#src/connectors/driverKit.js";
import type { FeishuLabels } from "./labels.js";
import { fieldsOf, listOf, optionalText, platformChanged, textOf, type Fields } from "./payload.js";

/** 一列怎么写成文字。 */
export interface BitableField {
  name: string;
  type: number;
  /** 平台按百分比显示的数字，存的是小数。 */
  percent: boolean;
  /** 只显示日期的列不写时间。 */
  wholeDays: boolean;
}

export function readField(value: unknown): BitableField {
  const field = fieldsOf(value);
  const property = fieldsOf(field.property ?? {});
  const dateFormat = optionalText(property.date_formatter);
  if (typeof field.type !== "number") throw platformChanged();
  return {
    name: textOf(field.field_name),
    type: field.type,
    percent: optionalText(property.formatter)?.endsWith("%") ?? false,
    wholeDays: dateFormat !== null && !/h/iu.test(dateFormat),
  };
}

export const CHECKBOX = 7;

export interface CellContext {
  labels: FeishuLabels;
  timeZone: string | undefined;
  /** 附件和不认识的内容，每遇到一处调用一次。 */
  onUnread(): void;
}

/** 单元格换成文字。认识的类型形状不对时抛 platform-changed，不能当成空格子。 */
export function bitableCell(value: unknown, field: BitableField, context: CellContext): string {
  if (value === null || value === undefined || value === "") return "";
  const { labels, onUnread } = context;
  // 公式和查找引用的结果总是数组，里面每一项才是对应类型的值。
  if (Array.isArray(value) && SINGLE.has(field.type)) {
    return joined(value.map((item) => bitableCell(item, field, context)));
  }
  switch (field.type) {
    case 1:
      if (typeof value === "string") return value;
      return listOf(value).map(segmentText).join("");
    case 2:
      return numberText(value, field.percent);
    case 3:
    case 13:
    case 1005:
      return textOf(value);
    case 4:
      return joined(listOf(value).flat().map(textOf));
    case 5:
    case 1001:
    case 1002:
      return dateText(value, field.wholeDays, context.timeZone);
    case CHECKBOX:
      if (typeof value !== "boolean") throw platformChanged();
      return value ? labels.yes : labels.no;
    case 11:
    case 23:
    case 1003:
    case 1004:
      return joined(itemsOf(value).map((item) => nameOf(item, onUnread)));
    case 15: {
      const link = fieldsOf(value);
      return optionalText(link.text) ?? optionalText(link.link) ?? "";
    }
    case 17:
      return joined(
        itemsOf(value).map((file) => {
          onUnread();
          return optionalText(file.name) ?? "";
        }),
      );
    case 18:
    case 21: {
      const { link_record_ids: ids } = fieldsOf(value);
      const count = listOf(ids ?? []).length;
      return count > 0 ? labels.linked(count) : "";
    }
    case 19:
    case 20: {
      const result = fieldsOf(value);
      if (typeof result.type !== "number") throw platformChanged();
      return bitableCell(result.value, { ...field, type: result.type }, context);
    }
    case 22: {
      const place = fieldsOf(value);
      return optionalText(place.full_address) ?? optionalText(place.name) ?? "";
    }
    default:
      // 平台以后新增的字段类型。
      onUnread();
      return "";
  }
}

const SINGLE = new Set([2, 3, 5, 7, 13, 15, 18, 19, 20, 21, 22, 1001, 1002, 1005]);

function segmentText(value: unknown): string {
  const { text } = typeof value === "string" ? { text: value } : fieldsOf(value);
  if (typeof text === "string") return text;
  throw platformChanged();
}

function numberText(value: unknown, percent: boolean): string {
  if (typeof value !== "number") throw platformChanged();
  // 去掉浮点误差：0.1 + 0.2 应该写成 0.3。
  const rounded = Number((percent ? value * 100 : value).toPrecision(15));
  return percent ? `${rounded}%` : String(rounded);
}

function dateText(value: unknown, wholeDays: boolean, timeZone: string | undefined): string {
  if (typeof value !== "number") throw platformChanged();
  const text = formatSheetDate(value, timeZone);
  return wholeDays ? text.slice(0, 10) : text;
}

/** 创建人是一个对象，人员列是一组。 */
function itemsOf(value: unknown): Fields[] {
  return (Array.isArray(value) ? value.flat() : [value]).map(fieldsOf);
}

function nameOf(item: Fields, onUnread: () => void): string {
  const name = optionalText(item.name) ?? optionalText(item.en_name);
  if (!name) onUnread();
  return name ?? "";
}

function joined(parts: readonly string[]): string {
  return parts.filter(Boolean).join("、");
}
