import { z } from "zod";
import { parseLibraryDate, type McodeWorkspaceModelTool } from "@mcode/shared";

const term = z.string().trim().min(1).max(100);
const documentLabel = z.string().trim().min(1).max(20);
const offset = z.int().min(0).max(1_000_000);

const from = z
  .string()
  .refine((value) => parseLibraryDate(value) !== null, "日期要写成 YYYY-MM-DD")
  .describe("开始日期 YYYY-MM-DD，含当天。不限日期时不传。")
  .optional();
const to = z
  .string()
  .refine((value) => parseLibraryDate(value) !== null, "日期要写成 YYYY-MM-DD")
  .describe("结束日期 YYYY-MM-DD，含当天。不限日期时不传。")
  .optional();
const department = z
  .string()
  .trim()
  .max(100)
  .describe("部门名称或其中一部分，例如“运营”。不确定部门写法时不传。")
  .optional();
const documentIds = z
  .array(documentLabel)
  .max(50)
  .describe("只在这些文档里查，写文档编号，例如 D1、D2。")
  .optional();

const findPoints = z.strictObject({
  terms: z
    .array(term)
    .max(12)
    .describe(
      "关键词。同一件事的几种写法都列上，例如 UIOC、用户体验事件、异常事件。不传时列出条件范围内的全部要点。",
    )
    .optional(),
  match: z
    .enum(["any", "all"])
    .describe("any：命中任意一个关键词（默认，用于同义写法）；all：全部命中。")
    .optional(),
  from,
  to,
  department,
  document_ids: documentIds,
  offset: offset.describe("从第几条开始，用于翻页。第一页不传。").optional(),
});

const findDocuments = z.strictObject({
  query: z
    .string()
    .trim()
    .max(200)
    .describe(
      "标题、摘要、关键词、要点里的文字，或在线文档所在的知识库和文件夹名。不传时按其他条件列出文档。",
    )
    .optional(),
  doc_type: z
    .string()
    .trim()
    .max(100)
    .describe("文档类型，要与资料库概况里的写法一致，例如“周报”。")
    .optional(),
  department,
  from,
  to,
  offset: offset.describe("从第几份开始，用于翻页。第一页不传。").optional(),
});

const searchOriginals = z.strictObject({
  terms: z
    .array(term)
    .min(1)
    .max(12)
    .describe("要在原文里找的词，命中任意一个就算。写原文里可能出现的说法，不要写整句话。"),
  document_ids: documentIds,
  department,
  from,
  to,
});

const readSection = z.strictObject({
  document: documentLabel
    .describe("文档编号，例如 D1。at 写来源编号时不用传，以来源所在的文档为准。")
    .optional(),
  at: z
    .string()
    .trim()
    .max(200)
    .describe(
      "从哪里读：来源编号（例如 S3，读它所在的章节）或工具结果给出的定位符。不传时从开头读。",
    )
    .optional(),
});

const queryTable = z.strictObject({
  document: documentLabel.describe("文档编号，例如 D1。"),
  table: z
    .string()
    .trim()
    .max(200)
    .describe(
      "工作表名或表格名。只有一个表时不用传；有几个表时先不带 filters 查一次，结果里会列出其他表的名称和行数。",
    )
    .optional(),
  filters: z
    .array(
      z.strictObject({
        column: z.string().trim().min(1).max(200).describe("列名，要与表头一致。"),
        op: z
          .enum([
            "equals",
            "contains",
            "not-equals",
            "date-range",
            "at-least",
            "at-most",
            "not-empty",
          ])
          .describe(
            "equals 等于；contains 包含；not-equals 不等于；date-range 日期在 value 到 to 之间；at-least 数字不小于；at-most 数字不大于；not-empty 不为空。",
          ),
        value: z
          .string()
          .max(500)
          .describe(
            "比较的值，not-empty 不需要。date-range 时是开始日期 YYYY-MM-DD，不传表示不限开始。",
          )
          .optional(),
        to: z
          .string()
          .max(100)
          .describe("date-range 的结束日期 YYYY-MM-DD，含当天；不传表示不限结束。")
          .optional(),
      }),
    )
    .max(12)
    .describe("筛选条件，同时满足才算。不传时统计整张表。")
    .optional(),
  group_by: z
    .string()
    .trim()
    .max(200)
    .describe("按这一列的值分组计数，例如“部门”。不需要分组时不传。")
    .optional(),
});

export const ANSWER_TOOL_INPUTS = {
  find_points: findPoints,
  find_documents: findDocuments,
  search_originals: searchOriginals,
  read_section: readSection,
  query_table: queryTable,
} as const;

export type AnswerToolName = keyof typeof ANSWER_TOOL_INPUTS;
export type AnswerToolInput<Name extends AnswerToolName> = z.infer<
  (typeof ANSWER_TOOL_INPUTS)[Name]
>;

const DESCRIPTIONS: Record<AnswerToolName, string> = {
  find_points:
    "按关键词、日期、部门查已经整理好的要点，结果带来源编号。回答事项、数量、进展类问题先用它。返回总条数；没取完时用 offset 继续，数数前必须取完。",
  find_documents:
    "按条件列出文档的卡片：文档编号、类型、部门、日期、整理状态、修改时间和摘要。用来确定有哪些文档、查哪几份；还没有整理的在线文档也能按标题找到。",
  search_originals:
    "重新打开原文，逐份按关键词查找，结果带来源编号。要点里查不到、文档只整理了一部分，或需要确认有没有遗漏时使用。",
  read_section: "读取一份文档某个位置所在章节的原文，每段带来源编号。需要上下文或核对细节时使用。",
  query_table:
    "按条件统计 Excel、CSV 或正文里的表格：由程序给出符合条件的行数、分组数量和对应的行。凡是表格里的数量都用它，不要自己数。先不带 filters 调用一次可以看到列名。",
};

/** 只保留各家模型都支持的 JSON Schema 关键字；长度等限制由 zod 在执行时检查。 */
const UNSUPPORTED_KEYWORDS = [
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
] as const;

export const ANSWER_TOOLS: McodeWorkspaceModelTool[] = Object.entries(ANSWER_TOOL_INPUTS).map(
  ([name, input]) => {
    const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(input, {
      override: ({ jsonSchema }) => {
        for (const keyword of UNSUPPORTED_KEYWORDS) delete jsonSchema[keyword];
      },
    });
    return { name, description: DESCRIPTIONS[name as AnswerToolName], inputSchema };
  },
);

export function isAnswerToolName(name: string): name is AnswerToolName {
  return Object.hasOwn(ANSWER_TOOL_INPUTS, name);
}
