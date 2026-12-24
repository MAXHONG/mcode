import type { McodeWorkspaceModelMessage, McodeWorkspaceModelTool } from "@mcode/shared";
import type { LibraryModelInfo } from "#src/library/catalog.js";
import { estimateTokens } from "#src/private-model/index.js";
import type { ToolName } from "./toolSchemas.js";

const OMITTED = "（内容已省略，需要时重新读）";
/** 一次要写 50 行，每行一两百字。 */
const MAX_OUTPUT_TOKENS = 16_000;
const MIN_INPUT_TOKENS = 4_000;
const MAX_RESULT_CHARS = 20_000;
const MIN_RESULT_CHARS = 1_500;
const MIN_WHOLE_TOKENS = 1_500;

export function outputLimit(model: LibraryModelInfo): number {
  const share = Math.max(1, Math.floor(model.contextWindow / 4));
  return Math.min(MAX_OUTPUT_TOKENS, model.maxOutputTokens, share);
}

export function inputLimit(
  model: LibraryModelInfo,
  tools: readonly McodeWorkspaceModelTool[],
): number {
  const reserved = outputLimit(model) + estimateTokens(JSON.stringify(tools));
  return Math.max(MIN_INPUT_TOKENS, Math.floor(model.contextWindow * 0.9) - reserved);
}

/** 同一轮的几个工具平分篇幅，不然刚返回的结果马上就因为太长被省略。 */
export function resultLimit(inputTokens: number, calls: number): number {
  const share = Math.floor((inputTokens * 0.4) / Math.max(calls, 1));
  return Math.min(MAX_RESULT_CHARS, Math.max(MIN_RESULT_CHARS, share));
}

/** 整份的内容和要点留得最久：先省略别的结果。 */
const isWhole = (message: McodeWorkspaceModelMessage) =>
  message.role === "tool" && message.toolName === ("read_whole" satisfies ToolName);

/** 这一轮里每个 read_whole 最多给多少 token。以前读过的整份还在，新的放不下时改成给要点，不把它们挤掉。 */
export function wholeLimit(
  messages: readonly McodeWorkspaceModelMessage[],
  inputTokens: number,
  calls: number,
): number {
  const kept = totalTokens(
    messages.filter((message) => message.role !== "tool" || isWhole(message)),
  );
  const room = Math.min(inputTokens * 0.6, (inputTokens - kept) * 0.8);
  return Math.max(MIN_WHOLE_TOKENS, Math.floor(room / Math.max(calls, 1)));
}

function messageTokens(message: McodeWorkspaceModelMessage): number {
  const extra =
    message.role === "assistant" ? JSON.stringify([message.toolCalls, message.reasoning]) : "";
  return estimateTokens(message.content) + estimateTokens(extra) + 8;
}

export function totalTokens(messages: readonly McodeWorkspaceModelMessage[]): number {
  return messages.reduce((total, message) => total + messageTokens(message), 0);
}

/**
 * 放不下时从最早的工具结果开始省略，最近一条留着。只换内容、不删消息：每次工具调用都要有对应的结果。
 * 返回有没有省略。
 */
export function omitOldResults(messages: McodeWorkspaceModelMessage[], limit: number): boolean {
  const newest = messages.findLastIndex(({ role }) => role === "tool");
  const results = [...messages.keys()].filter(
    (index) =>
      index < newest && messages[index]!.role === "tool" && messages[index]!.content !== OMITTED,
  );
  const [others, wholes] = [false, true].map((wanted) =>
    results.filter((index) => isWhole(messages[index]!) === wanted),
  );
  let total = totalTokens(messages);
  let isOmitted = false;
  for (const index of [...others!, ...wholes!]) {
    if (total <= limit) break;
    const message = messages[index]!;
    const replaced = { ...message, content: OMITTED };
    total += messageTokens(replaced) - messageTokens(message);
    messages[index] = replaced;
    isOmitted = true;
  }
  return isOmitted;
}
