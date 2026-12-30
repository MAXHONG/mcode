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

const USE_POINTS = "可以用已整理的要点回答，并说明没有核对原文；没有要点的，说明这次没有查到内容。";

const FAILURES: Partial<Record<LibraryIssueCode, string>> = {
  "not-found": "没有这份文档、这张表或这个位置。请核对编号和名称。",
  "invalid-request": "查询条件不可用，请核对后重试。",
  "file-not-found": "找不到原文件，可能已经移动或删除。",
  "file-encrypted": "原文件有密码，打不开。",
  "file-empty": "这份文档里没有内容。",
  "file-too-large": "原文太大，读不了。",
  "needs-ocr": "原文只有图片，读不出文字。",
  "parse-timeout": "原文太大或平台响应太慢，读取超时，内容没有算进去，回答时要说明。",
  "open-failed": `平台这次没有给出这份在线文档的内容，可以再试一次；仍然不行就不要再试。${USE_POINTS}`,
  "source-signed-out": `这份在线文档所在的账号没有登录，打不开原文，不要重试。${USE_POINTS}`,
  "source-disabled": `这份在线文档所属的连接器停用了，打不开原文，不要重试。${USE_POINTS}`,
  "source-offline": `现在连不上这份在线文档所在的平台，打不开原文，不要反复重试。${USE_POINTS}`,
  "source-rate-limited": `平台正在限制访问次数，暂时打不开这份在线文档，不要反复重试。${USE_POINTS}`,
  "source-quota-exceeded": `这个月的平台接口次数用完了，打不开这份在线文档，不要重试。${USE_POINTS}`,
  "source-not-authorized":
    "用户的账号还没有授权 Mcode 读取这一类在线文档，内容没有算进去，回答时要说明可以在设置的“连接”里补授权。",
  "source-forbidden": "用户没有这份在线文档的阅读权限，内容没有算进去，回答时要说明。",
  "source-restricted": "这份在线文档不允许复制或下载，读不到内容，回答时要说明。",
  "source-removed": "这份在线文档已经被删除。",
  "source-unsupported": "这种在线文档读不出内容，请用户打开链接查看。",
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
