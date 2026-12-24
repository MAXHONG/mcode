import type { EditTest, McodeWorkspaceModelTool } from "@mcode/shared";
import { z } from "zod";

const TESTS = [
  "is",
  "is-not",
  "contains",
  "not-contains",
  "at-least",
  "at-most",
  "empty",
  "not-empty",
] as const satisfies readonly EditTest[];

/** 编号：模型有时写成数字。要写进文档的内容不这样放宽，免得把空值写成“null”。 */
const ref = z.coerce.string().min(1).max(60);
const name = z.string().min(1).max(200);
const words = z.string().max(10_000);

const document = ref.describe("文档编号，例如 1；查资料时见到的写 L1。");
const sheet = name.describe("工作表或数据表的名字。只有一张时不用写。").optional();
const from = ref.describe("接着读时，写上次结果末尾给出的编号。").optional();
const say = z
  .string()
  .min(1)
  .max(200)
  .describe("用一句话说明这一项做什么，给用户看，例如：把“状态”改成“已回复”。");
const rows = z
  .array(ref)
  .min(1)
  .max(500)
  .describe("哪些行：行号“12”，一段“12-40”，或 find_rows 给的结果编号“S1”。");
const conditions = z
  .array(
    z.strictObject({
      column: name.describe("列名，和表头一样。"),
      test: z
        .enum(TESTS)
        .describe(
          "is 等于；is-not 不等于；contains、not-contains 包含、不包含；at-least、at-most 数字或日期不小于、不大于（含当天）；empty、not-empty 没有填、填了。",
        ),
      values: z
        .array(z.string().max(500))
        .max(50)
        .describe(
          "比较的值，日期写 YYYY-MM-DD。is 写几个时，等于其中一个就算。empty、not-empty 不写。",
        )
        .optional(),
    }),
  )
  .max(10)
  .describe("几个条件都符合才算。");
const cells = z
  .array(
    z.strictObject({
      column: name.describe("列名，和表头一样。"),
      value: words.describe("要写的内容；空文字表示清空这一格。在线表格里以 = 开头的是公式。"),
    }),
  )
  .min(1)
  .max(50);

const readDocument = z.strictObject({ document, sheet, from });

const findRows = z.strictObject({
  document,
  sheet,
  conditions: conditions.optional(),
  columns: z.array(name).max(50).describe("只看这几列；不写时给全部列。").optional(),
  sum: z
    .array(name)
    .min(1)
    .max(5)
    .describe("要合计的数字列。程序在符合条件的全部行上算，不要自己加。")
    .optional(),
  group_by: name
    .describe("按这一列分组，给出每一组有多少行；写了 sum 时连同每一组的合计。")
    .optional(),
  show: z
    .boolean()
    .describe("true：把符合的行做成表格直接显示给用户。用户要看筛选结果时用。")
    .optional(),
  from,
});

const readWhole = z.strictObject({
  document,
  sheet: name.describe("只读这一张表时写。不写时读全部的表。").optional(),
  question: z
    .string()
    .min(1)
    .max(1_000)
    .describe("用户想知道什么，写完整。文档太长时，程序照着它一段一段记要点。"),
});

const readComments = z.strictObject({
  document,
  sheet,
  rows: rows.describe("只有按记录查评论的表要写：查哪些行的评论，一次最多 100 行。").optional(),
});

const searchLibrary = z.strictObject({
  words: z
    .array(z.string().min(1).max(100))
    .min(1)
    .max(8)
    .describe("关键词，同一件事的几种说法都写上，命中一个就算。"),
});

const showGuide = z.strictObject({
  guide: ref.describe("“怎么点”的编号。"),
  show: z
    .boolean()
    .describe("true：把步骤和官方说明一起显示给用户。先看过，确定是用户要的再写。")
    .optional(),
});

const askUser = z.strictObject({
  question: z.string().min(1).max(500).describe("只问一个问题，说清楚为什么要问。"),
  documents: z
    .array(ref)
    .min(1)
    .max(5)
    .describe(
      "用户用名字提到、也要改，但现在只能读的文档，写查资料时见到的编号，例如 L1。用户点一下就能加进来。",
    )
    .optional(),
});

const suggestUndo = z.strictObject({
  say: z.string().min(1).max(500).describe("告诉用户会退回什么，请他点下面的“退回去”。"),
  document: ref.describe("只退其中一篇时写文档编号。全部都退时不写。").optional(),
  sheet,
  rows: rows.describe("只退其中几行时写，用现在的行号。").optional(),
  paragraphs: z
    .array(ref)
    .min(1)
    .max(500)
    .describe("只退其中几段时写，例如 P3，或一段“P3-P20”。")
    .optional(),
  only: z
    .enum(["set-text", "insert-text", "set-values", "add-rows", "remove"])
    .describe("只退其中一种改动时写：改段落、插入段落、填写格子、加行、删除（把删掉的加回来）。")
    .optional(),
});

const rowEdits = {
  document,
  sheet,
  rows: rows.optional(),
  set: cells.describe("rows 里的每一行都写成同样的内容。").optional(),
  each: z
    .array(z.strictObject({ row: ref.describe("行号，例如 12。"), set: cells }))
    .min(1)
    .max(200)
    .describe("每一行写的不一样时用。")
    .optional(),
  say,
};

const planRows = z.strictObject({
  ...rowEdits,
  write_later: z
    .strictObject({
      columns: z.array(name).min(1).max(20),
      how: z
        .string()
        .min(1)
        .max(2_000)
        .describe("每一格写什么、写多长、根据什么写。会原样给用户看。"),
      samples: z
        .array(z.strictObject({ row: ref.describe("行号，例如 12。"), set: cells }))
        .min(1)
        .max(2)
        .describe("从 rows 里选 1 到 2 行，按写法真的写好，每一列都要写。用户同意以后照样写进去。"),
    })
    .describe(
      "每一行都要看内容再想、又超过 20 行时用：现在写明写法和一两行样例，用户同意以后再分批写其余的。",
    )
    .optional(),
});

const textEdits = {
  document,
  edits: z
    .array(
      z.strictObject({
        paragraph: ref.describe("段落编号，例如 P3。"),
        find: words
          .min(1)
          .describe("只换这一段里的这几个字，必须在这一段里恰好出现一次。不写时换掉整段。")
          .optional(),
        text: words.describe("换成什么。"),
      }),
    )
    .min(1)
    .max(200)
    .optional(),
  insert: z
    .strictObject({
      after: ref.describe("插在哪一段后面，例如 P3；插在最前面写 start。"),
      paragraphs: z
        .array(
          z.strictObject({
            kind: z.enum(["heading", "paragraph", "list"]),
            level: z.int().min(1).max(6).describe("只用于 heading。").optional(),
            text: words.min(1),
          }),
        )
        .min(1)
        .max(100),
    })
    .optional(),
  remove: z.array(ref).min(1).max(200).describe("要删掉的段落编号。").optional(),
  say,
};

const planText = z.strictObject({
  ...textEdits,
  rewrite_later: z
    .strictObject({
      paragraphs: z.array(ref).min(1).max(1_000).describe("段落编号，或一段“P3-P20”。"),
      how: z.string().min(1).max(2_000).describe("怎么改。会原样给用户看。"),
      samples: z
        .array(
          z.strictObject({
            paragraph: ref.describe("段落编号，例如 P3。"),
            text: words.min(1).describe("整段换成什么。"),
          }),
        )
        .min(1)
        .max(2)
        .describe("从 paragraphs 里选 1 到 2 段，按改法真的改好。用户同意以后照样写进去。"),
    })
    .describe("要改的超过 20 段时用：现在写明改法和一两段样例，用户同意以后再分批写其余的。")
    .optional(),
});

const tableEdits = z.strictObject({
  document,
  sheet,
  add_rows: z
    .array(cells)
    .min(1)
    .max(200)
    .describe("新加的几行，加在最后；最后一行是合计时加在合计上面，做不到的会在结果里说。")
    .optional(),
  remove_rows: rows.describe("要删掉的行，写法和 rows 一样。").optional(),
  sort: z
    .array(z.strictObject({ column: name, descending: z.boolean().optional() }))
    .min(1)
    .max(5)
    .describe("真的调换行的顺序，所有人都会看到。用户只是想看时不要用。")
    .optional(),
  view: z
    .strictObject({ name: name.max(50), conditions })
    .describe("新建一个筛选视图，不改别人的视图。")
    .optional(),
  say,
});

const drop = z.array(z.int()).max(50).describe("前面列过、现在不要的几项，写项的编号。").optional();

const commentEdits = z
  .array(
    z.strictObject({
      comment: ref.describe("评论编号，例如 C1。"),
      text: words.describe("把评论划中的原文换成什么。不用改正文时不写。").optional(),
      reply: words.min(1).describe("回复的话。以用户本人的名义发出，不要 @ 人。").optional(),
      resolve: z.boolean().describe("true：处理完标成已解决。").optional(),
    }),
  )
  .min(1)
  .max(100);

const planComments = z.strictObject({
  document,
  each: commentEdits.describe("要处理的。").optional(),
  leave: z
    .array(
      z.strictObject({
        comment: ref.describe("评论编号，例如 C1。"),
        why: z.string().min(1).max(200).describe("为什么不处理，给用户看，例如：预算要你自己定。"),
      }),
    )
    .min(1)
    .max(100)
    .describe("没有解决、这次不处理的，每条说明原因；计划和结果里都会列给用户。")
    .optional(),
  drop,
});

const answerComments = z.strictObject({ document, each: commentEdits });

const submitPlan = z.strictObject({
  note: z
    .string()
    .min(1)
    .max(1_000)
    .describe("用两三句话告诉用户打算怎么做，有拿不准的也写上。数量由程序显示，不用写。"),
  drop,
  todos: z
    .array(
      z.strictObject({
        text: z.string().min(1).max(300),
        guide: ref.describe("“怎么点”的编号，没有合适的不写。").optional(),
      }),
    )
    .max(10)
    .describe("接口做不到、要用户自己去网页上做的。")
    .optional(),
});

const skipChanges = z.strictObject({
  item: z.int().describe("计划里第几项。"),
  places: z
    .array(ref)
    .min(1)
    .max(500)
    .describe("只是其中几处不做时写：行号“12”“12-40”，段落“P3”，评论“C1”。整项都不做时不写。")
    .optional(),
});

const writeRows = z.strictObject({
  rows: z.array(z.strictObject({ row: ref.describe("行号，例如 12。"), set: cells })).max(100),
});

const writeText = z.strictObject({
  paragraphs: z
    .array(
      z.strictObject({
        paragraph: ref.describe("段落编号，例如 P3。"),
        text: words.describe("整段换成什么。"),
      }),
    )
    .max(100),
});

const INPUTS = {
  read_document: readDocument,
  read_whole: readWhole,
  find_rows: findRows,
  read_comments: readComments,
  search_library: searchLibrary,
  show_guide: showGuide,
  ask_user: askUser,
  suggest_undo: suggestUndo,
  plan_rows: planRows,
  plan_text: planText,
  plan_table: tableEdits,
  plan_comments: planComments,
  submit_plan: submitPlan,
  change_rows: z.strictObject(rowEdits),
  change_text: z.strictObject(textEdits),
  change_table: tableEdits,
  answer_comments: answerComments,
  skip_changes: skipChanges,
  write_rows: writeRows,
  write_text: writeText,
} as const;

export type ToolName = keyof typeof INPUTS;
export type ToolInput<Name extends ToolName> = z.infer<(typeof INPUTS)[Name]>;

const DESCRIPTIONS: Record<ToolName, string> = {
  read_document:
    "读一份文档。文字文档一段一个编号（P1、P2…）；表格先给出有哪几张表、列名、每一列要填什么，再一行一行给出。一次放不下时，结果末尾写着从哪里接着读。",
  read_whole:
    "把整份文档读完，用来回答整份的问题：总结、待办、有没有写到某件事。放得下就给全文；太长时程序分几段读，每一段照 question 记下要点，把全部要点给你。只想看其中一处用 read_document；计数、合计、筛选用 find_rows。",
  find_rows:
    "在整张表里按条件找行，也用来计数、合计、分组。有多少行、合计多少由程序算，以它为准，不要自己数、自己加。结果有一个编号（S1、S2…），后面可以整批用。不写条件时是全部行。",
  read_comments: "读一份文档的评论，每条一个编号（C1、C2…），带回复和有没有解决。",
  search_library:
    "在公司资料库里找资料，只在用户给的文档不够用时才查。找到的文档用 read_document 打开。",
  show_guide: "接口做不到时，看用户在网页上怎么点。",
  ask_user: "资料里查不到、又不能猜的，问用户。问了就等用户回答。",
  suggest_undo:
    "用户想撤销以前的改动时用：给用户一个“退回去”按钮，点了由程序照原来的内容写回去。不会真的退。",
  plan_rows: "计划填写或修改表格里的行。这时不会真的写，要等用户同意。",
  plan_text: "计划修改文字文档：改段落、插段落、删段落。这时不会真的写，要等用户同意。",
  plan_table: "计划加行、删行、排序、新建筛选视图。这时不会真的做，要等用户同意。",
  plan_comments:
    "计划处理评论：改划中的原文、回复、标成已解决，三样按需要写。原文没有改成时，后两样自动不做。不处理的写在 leave 里。",
  submit_plan: "把前面列的几项交给用户，等用户点“开始”。",
  change_rows: "写表格里的行。",
  change_text: "改文字文档。",
  change_table: "加行、删行、排序、新建筛选视图。",
  answer_comments: "处理评论：改划中的原文、回复、标成已解决。",
  skip_changes: "计划里还没做的，按用户的意思不做了。",
  write_rows: "交出这一批每一行写的内容。看不出该写什么的行不用列。",
  write_text: "交出这一批每一段改成什么。不用改的段落不用列。",
};

/** 每个阶段的名单写死在这里：出计划时一个会改的都没有，开始以后不能再去查计划外的资料。 */
export const PLAN_TOOLS = [
  "read_document",
  "read_whole",
  "find_rows",
  "read_comments",
  "search_library",
  "show_guide",
  "ask_user",
  "suggest_undo",
  "plan_rows",
  "plan_text",
  "plan_table",
  "plan_comments",
  "submit_plan",
] as const satisfies readonly ToolName[];

export const RUN_TOOLS = [
  "read_document",
  "find_rows",
  "read_comments",
  "change_rows",
  "change_text",
  "change_table",
  "answer_comments",
  "skip_changes",
] as const satisfies readonly ToolName[];

/** 同意以后分批写内容。 */
export const WRITE_ROWS_TOOLS = [
  "read_document",
  "find_rows",
  "write_rows",
] as const satisfies readonly ToolName[];

export const WRITE_TEXT_TOOLS = [
  "read_document",
  "find_rows",
  "write_text",
] as const satisfies readonly ToolName[];

/** 只保留各家模型都支持的写法；长度等限制在执行时由 zod 检查。 */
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

export function toolList(names: readonly ToolName[]): McodeWorkspaceModelTool[] {
  return names.map((toolName) => {
    const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(INPUTS[toolName], {
      override: ({ jsonSchema }) => {
        for (const keyword of UNSUPPORTED_KEYWORDS) delete jsonSchema[keyword];
      },
    });
    return { name: toolName, description: DESCRIPTIONS[toolName], inputSchema };
  });
}

type ParsedInput<Name extends ToolName> =
  | { ok: true; input: ToolInput<Name> }
  | { ok: false; problem: string };

/** problem 写给模型看，只说哪里不对，不带它写的内容。 */
export function parseToolInput<Name extends ToolName>(
  toolName: Name,
  value: unknown,
): ParsedInput<Name> {
  const parsed = INPUTS[toolName].safeParse(value);
  if (parsed.success) return { ok: true, input: parsed.data as ToolInput<Name> };
  const [issue] = parsed.error.issues;
  const path = issue?.path.join(".");
  const extra = issue?.code === "unrecognized_keys" ? `，没有 ${issue.keys.join("、")} 这一项` : "";
  return { ok: false, problem: `参数格式不对${path ? `：${path}` : ""}${extra}。改好后再调用。` };
}
