import type { McodeWorkspaceModelMessage, McodeWorkspaceModelTool } from "@mcode/shared";
import type { LibraryModelInfo } from "#src/library/catalog.js";

const OMITTED_RESULT = "结果已省略，需要时重新查询";

export function isOmittedResult(message: McodeWorkspaceModelMessage): boolean {
  return message.role === "tool" && message.content === OMITTED_RESULT;
}

const MAX_ANSWER_TOKENS = 16_000;
const MIN_INPUT_TOKENS = 4_000;
const MAX_RESULT_CHARS = 12_000;
const MIN_RESULT_CHARS = 1_500;

/** 粗略估算：中文按一字一个，其他按三个字符一个，宁可偏大。 */
export function estimateTokens(text: string): number {
  let wide = 0;
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) > 0x7f) wide += 1;
  return Math.ceil(wide + (text.length - wide) / 3);
}

function messageTokens(message: McodeWorkspaceModelMessage): number {
  const extra =
    message.role === "assistant" ? JSON.stringify([message.toolCalls, message.reasoning]) : "";
  return estimateTokens(message.content) + estimateTokens(extra) + 8;
}

export function totalTokens(messages: readonly McodeWorkspaceModelMessage[]): number {
  return messages.reduce((total, message) => total + messageTokens(message), 0);
}

export function answerTokenLimit(model: LibraryModelInfo): number {
  return Math.min(
    MAX_ANSWER_TOKENS,
    model.maxOutputTokens,
    Math.max(1, Math.floor(model.contextWindow / 4)),
  );
}

export function inputTokenLimit(
  model: LibraryModelInfo,
  tools: readonly McodeWorkspaceModelTool[],
): number {
  const reserved = answerTokenLimit(model) + estimateTokens(JSON.stringify(tools));
  return Math.max(MIN_INPUT_TOKENS, Math.floor(model.contextWindow * 0.9) - reserved);
}

/** 同一轮的几个工具平分篇幅，否则刚返回的结果会立刻因超出上下文被省略。 */
export function toolResultLimit(inputTokens: number, calls: number): number {
  const share = Math.floor((inputTokens * 0.5) / Math.max(calls, 1));
  return Math.min(MAX_RESULT_CHARS, Math.max(MIN_RESULT_CHARS, share));
}

/**
 * 超出预算时从最早的工具结果开始省略，最近一条始终保留。只换内容不删消息：
 * 协议要求每个 toolCall 都有对应的结果。返回是否省略了内容。
 */
export function omitOldResults(messages: McodeWorkspaceModelMessage[], limit: number): boolean {
  const newest = messages.findLastIndex((message) => message.role === "tool");
  let total = totalTokens(messages);
  let omitted = false;
  for (let index = 0; index < newest && total > limit; index += 1) {
    const message = messages[index]!;
    if (message.role !== "tool" || isOmittedResult(message)) continue;
    const replaced = { ...message, content: OMITTED_RESULT };
    total += messageTokens(replaced) - messageTokens(message);
    messages[index] = replaced;
    omitted = true;
  }
  return omitted;
}
