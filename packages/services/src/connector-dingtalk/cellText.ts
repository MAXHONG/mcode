import { formatSheetDate } from "../connectors/driverKit.js";
import { isObject, type JsonObject, optionalText } from "./shape.js";

/** 勾选框的两种写法；没有勾选的行平台不返回这一格，由读表的地方补上。 */
const CHECKED = "是";
export const UNCHECKED = "否";

export interface CellText {
  text: string;
  /** 有内容但没能换成文字：平台只给了人员编号、附件没有读，或者格式不认识。 */
  unread: boolean;
}

const EMPTY: CellText = { text: "", unread: false };
const DATE_TYPES = new Set(["date", "createdTime", "lastModifiedTime"]);

/** AI 表格的一个单元格。平台不给姓名、部门名和群名时如实写明，不留空也不猜。 */
export function cellText(value: unknown, fieldType: string): CellText {
  if (value === null || value === undefined) return EMPTY;
  if (typeof value === "boolean") return known(value ? CHECKED : UNCHECKED);
  if (typeof value === "string" || typeof value === "number") {
    return known(DATE_TYPES.has(fieldType) ? dateText(value) : String(value));
  }
  if (Array.isArray(value)) {
    const parts = value.map((item) => cellText(item, fieldType));
    return {
      text: parts.flatMap(({ text }) => text || []).join("、"),
      unread: parts.some(({ unread }) => unread),
    };
  }
  return isObject(value) ? objectText(value, fieldType) : EMPTY;
}

function known(text: string): CellText {
  return { text, unread: false };
}

/** 平台给带时区的时间，换成表格里常见的写法；没有时区的换算会差出几小时，原样保留。 */
function dateText(value: string | number): string {
  const zoned = typeof value === "number" || /T.+(?:Z|[+-]\d{2}:?\d{2})$/u.test(value);
  const milliseconds = typeof value === "number" ? value : Date.parse(value);
  return (zoned && formatSheetDate(milliseconds)) || String(value);
}

/** 只有编号、没有名字的对象。 */
const NAMELESS: ReadonlyArray<{ keys: readonly string[]; label: string }> = [
  { keys: ["userId", "userRef"], label: "姓名未提供" },
  { keys: ["deptId", "departmentId"], label: "部门名称未提供" },
  { keys: ["cid", "openConversationId"], label: "群名未提供" },
];

function objectText(value: JsonObject, fieldType: string): CellText {
  if (Array.isArray(value.linkedRecordIds)) {
    const { length } = value.linkedRecordIds;
    return length > 0 ? { text: `关联 ${length} 条记录`, unread: true } : EMPTY;
  }
  if (typeof value.markdown === "string") return known(value.markdown.trim());
  const file = optionalText(value, "filename");
  if (file) return { text: file, unread: true };
  for (const key of ["fullAddress", "address", "name", "text", "link"]) {
    const text = optionalText(value, key);
    if (text) return known(text);
  }
  for (const { keys, label } of NAMELESS) {
    const id = keys.map((key) => identifier(value[key])).find((found) => found !== null);
    if (id) return { text: `${label}（${id}）`, unread: true };
  }
  // 公式和引用字段把结果包了一层。
  if ("value" in value) return cellText(value.value, fieldType);
  return Object.keys(value).length > 0 ? { text: "（无法识别的内容）", unread: true } : EMPTY;
}

function identifier(value: unknown): string | null {
  return (typeof value === "string" && value !== "") || typeof value === "number"
    ? String(value)
    : null;
}
