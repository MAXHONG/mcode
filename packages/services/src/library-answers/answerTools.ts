import {
  LibraryError,
  libraryErrorCode,
  type LibraryIssueCode,
  type LibraryTurnStage,
} from "@mcode/shared";
import { queryTable, readSection } from "./readingTools.js";
import { clipText } from "./resultText.js";
import { findDocuments, findPoints, searchOriginals } from "./searchTools.js";
import { type AnswerToolContext, ToolInputError } from "./toolContext.js";
import {
  ANSWER_TOOL_INPUTS,
  isAnswerToolName,
  type AnswerToolInput,
  type AnswerToolName,
} from "./toolSchemas.js";

interface AnswerToolResult {
  text: string;
  isError: boolean;
}

type Handlers = {
  [Name in AnswerToolName]: (
    input: AnswerToolInput<Name>,
    context: AnswerToolContext,
  ) => Promise<string>;
};

const HANDLERS: Handlers = {
  find_points: findPoints,
  find_documents: findDocuments,
  search_originals: searchOriginals,
  read_section: readSection,
  query_table: queryTable,
};

const STAGES: Record<AnswerToolName, LibraryTurnStage> = {
  find_points: "searching",
  find_documents: "searching",
  search_originals: "reading",
  read_section: "reading",
  query_table: "reading",
};

const FAILURES: Partial<Record<LibraryIssueCode, string>> = {
  "not-found": "没有这份文档、这张表或这个位置。请核对编号和名称。",
  "invalid-request": "查询条件不可用，请核对后重试。",
  "file-not-found": "找不到原文件，可能已经移动或删除。",
  "file-encrypted": "原文件有密码，打不开。",
  "needs-ocr": "原文件是扫描件，读不出文字。",
  "parse-timeout": "原文件太大，读取超时。请缩小范围。",
};

/** 表格查询条件不可用时，指出是哪一部分。 */
const TABLE_PROBLEMS: Readonly<Record<string, string>> = {
  table:
    "没有这个表，或者有几个表都符合条件而没有写明 table。不带 table、filters 和 group_by 查一次可以看到各个表的名称和列名。",
  column: "没有这一列，或者有几列都符合。不带 filters 和 group_by 查一次可以看到全部列名。",
  value: "筛选的值不可用。at-least 和 at-most 只能比较数字；日期用 date-range，写成 YYYY-MM-DD。",
};

export function stageOfTool(name: string): LibraryTurnStage | null {
  return isAnswerToolName(name) ? STAGES[name] : null;
}

/** 执行一次工具调用。参数不对、查不到、打不开都以文字返回给模型；只有取消会抛出。 */
export async function runAnswerTool(
  name: string,
  input: unknown,
  context: AnswerToolContext,
): Promise<AnswerToolResult> {
  if (!isAnswerToolName(name)) {
    const names = Object.keys(ANSWER_TOOL_INPUTS).join("、");
    return { text: `没有这个工具。可用的工具只有：${names}。`, isError: true };
  }
  try {
    return { text: await execute(name, input, context), isError: false };
  } catch (error) {
    context.signal.throwIfAborted();
    if (error instanceof ToolInputError) return { text: error.message, isError: true };
    const code = libraryErrorCode(error) ?? "internal";
    const problem = error instanceof LibraryError && TABLE_PROBLEMS[error.detail ?? ""];
    const text = problem || FAILURES[code] || `这次查询没有成功（${code}）。`;
    return { text, isError: true };
  }
}

function execute<Name extends AnswerToolName>(
  name: Name,
  input: unknown,
  context: AnswerToolContext,
): Promise<string> {
  const parsed = ANSWER_TOOL_INPUTS[name].safeParse(withoutBlanks(input));
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "参数"}：${issue.message}`,
    );
    throw new ToolInputError(`参数不正确，请改正后重试。${clipText(problems.join("；"), 600)}`);
  }
  return HANDLERS[name](parsed.data as AnswerToolInput<Name>, context);
}

/** 不少模型会把不用的参数写成 null 或空字符串，按没有传处理。 */
function withoutBlanks(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(withoutBlanks);
  if (typeof input !== "object" || input === null) return input;
  return Object.fromEntries(
    Object.entries(input)
      .filter(([, value]) => value !== null && value !== "")
      .map(([key, value]) => [key, withoutBlanks(value)]),
  );
}
