import type { FeishuBrand } from "./endpoints.js";

/** 写进标题和正文里的固定文字。飞书的内容用中文，Lark 的用英文。 */
export interface FeishuLabels {
  untitled: string;
  drive: string;
  wikiLibrary: string;
  withChildren: string;
  yes: string;
  no: string;
  linked(count: number): string;
  attachment(name: string): string;
  partialTable: string;
  person(name: string): string;
  unknownPerson: string;
  objective: string;
  keyResult: string;
  resolved: string;
  unresolved: string;
}

const LABELS: Record<FeishuBrand, FeishuLabels> = {
  feishu: {
    untitled: "未命名文档",
    drive: "我的空间",
    wikiLibrary: "我的文档库",
    withChildren: "包括它下面的所有页面",
    yes: "是",
    no: "否",
    linked: (count) => `关联 ${count} 条`,
    attachment: (name) => `附件：${name}`,
    partialTable: "（上面这张表没有读全）",
    person: (name) => `@${name}`,
    unknownPerson: "@（未知人员）",
    objective: "目标：",
    keyResult: "关键结果：",
    resolved: "已解决",
    unresolved: "未解决",
  },
  lark: {
    untitled: "Untitled",
    drive: "My Space",
    wikiLibrary: "My Library",
    withChildren: "Includes all pages below it",
    yes: "Yes",
    no: "No",
    linked: (count) => `${count} linked`,
    attachment: (name) => `Attachment: ${name}`,
    partialTable: "(The table above was not read in full.)",
    person: (name) => `@${name}`,
    unknownPerson: "@(unknown)",
    objective: "Objective: ",
    keyResult: "Key result: ",
    resolved: "Resolved",
    unresolved: "Unresolved",
  },
};

export function labelsOf(brand: FeishuBrand): FeishuLabels {
  return LABELS[brand];
}

/** 名称写在一行里，用来拼路径和标题。 */
export function plainName(value: string | null, fallback: string): string {
  return value?.replace(/\s+/gu, " ").trim() || fallback;
}
