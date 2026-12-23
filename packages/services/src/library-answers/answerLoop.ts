import { setTimeout as delay } from "node:timers/promises";
import {
  LibraryError,
  libraryErrorCode,
  type LibraryCitation,
  type LibraryCoverage,
  type LibraryIssue,
  type LibraryModelRef,
  type LibraryTurn,
  type LibraryTurnStage,
  type McodeWorkspaceModelMessage,
} from "@mcode/shared";
import {
  LIBRARY_TRANSIENT_ISSUES,
  type LibraryCatalog,
  type LibraryModelGateway,
  type LibraryModelInfo,
  type LibraryModelRequest,
  type LibraryModelResponse,
} from "#src/library/catalog.js";
import { withAbort } from "./abort.js";
import {
  buildHistory,
  buildSystemPrompt,
  loadLibraryFacts,
  SEARCH_FIRST,
  withoutToolCalls,
} from "./answerPrompt.js";
import { runAnswerTool, stageOfTool } from "./answerTools.js";
import { checkCitations } from "./citationCheck.js";
import { renderCitations, stripThinking, unwrapMarkdownFence } from "./citations.js";
import {
  answerTokenLimit,
  inputTokenLimit,
  isOmittedResult,
  omitOldResults,
  toolResultLimit,
  totalTokens,
} from "./messageBudget.js";
import { SourceRegistry } from "./sourceRegistry.js";
import { ANSWER_TOOLS } from "./toolSchemas.js";

const MAX_TOOL_ROUNDS = 14;
const MAX_CALLS_PER_ROUND = 16;
const REQUEST_TIMEOUT_MS = 5 * 60_000;
const RETRY_DELAY_MS = 3_000;
/** 查到这个时候就要求作答，给整轮 12 分钟的上限留出写答案的时间。 */
const ANSWER_AFTER_MS = 8 * 60_000;
/** 在来源编号中间截断时留下的半个标记。 */
const CUT_MARK = /[[【（(]\s*(?:S\d*)?$/iu;

type ToolCall = NonNullable<LibraryModelResponse["toolCalls"]>[number];

interface AnswerLoopDeps {
  catalog: LibraryCatalog;
  gateway: LibraryModelGateway;
  now(): number;
}

interface AnswerLoopInput {
  turnId: string;
  question: string;
  /** 同一对话里更早的轮次，从旧到新。 */
  earlier: readonly LibraryTurn[];
  model: LibraryModelInfo;
  signal: AbortSignal;
  onStage(stage: LibraryTurnStage): void;
}

interface AnswerOutcome {
  answer: string;
  citations: LibraryCitation[];
  coverage: LibraryCoverage;
  issue: LibraryIssue | null;
  model: LibraryModelRef;
  requests: number;
  toolCalls: number;
  failedToolCalls: number;
}

/** 完成一轮回答。失败抛 LibraryError；取消时抛 signal.reason。 */
export async function runAnswerLoop(
  deps: AnswerLoopDeps,
  input: AnswerLoopInput,
): Promise<AnswerOutcome> {
  const { catalog, now } = deps;
  const { signal, model, turnId } = input;
  const startedAt = now();
  const coverage = await withAbort(catalog.checkCoverage(), signal);
  const facts = await withAbort(loadLibraryFacts(catalog, coverage), signal);

  const registry = new SourceRegistry();
  const inputLimit = inputTokenLimit(model, ANSWER_TOOLS);
  const history = buildHistory(input.earlier, registry, Math.floor(inputLimit * 0.3));
  const messages: McodeWorkspaceModelMessage[] = [
    { role: "system", content: buildSystemPrompt(facts, startedAt) },
    ...history,
    { role: "user", content: input.question },
  ];
  const questionIndex = messages.length - 1;

  let requests = 0;
  let toolCalls = 0;
  let failedToolCalls = 0;
  let sentBack = false;

  const request = async (final: boolean): Promise<LibraryModelResponse> => {
    let limit = inputLimit;
    for (;;) {
      omitOldResults(messages, limit);
      requests += 1;
      try {
        return await generate(deps.gateway, {
          purpose: "answer",
          ...(final
            ? { messages: withoutToolCalls(messages, questionIndex) }
            : { messages: [...messages], tools: ANSWER_TOOLS }),
          maxOutputTokens: answerTokenLimit(model),
          timeoutMs: REQUEST_TIMEOUT_MS,
          signal,
        });
      } catch (error) {
        // 按字数估算可能偏小；模型说放不下时再收紧，直到没有可以省略的内容。
        if (libraryErrorCode(error) !== "too-long") throw error;
        limit = Math.floor(totalTokens(messages) * 0.6);
        if (!omitOldResults(messages, limit)) throw error;
      }
    }
  };

  const runTools = async (calls: readonly ToolCall[]) => {
    const maxChars = toolResultLimit(inputLimit, Math.min(calls.length, MAX_CALLS_PER_ROUND));
    for (const [position, call] of calls.entries()) {
      signal.throwIfAborted();
      const stage = stageOfTool(call.name);
      if (stage) input.onStage(stage);
      const result =
        position < MAX_CALLS_PER_ROUND
          ? await runAnswerTool(call.name, call.input, { catalog, registry, maxChars, signal })
          : { text: `一次最多调用 ${MAX_CALLS_PER_ROUND} 个工具，这一个没有执行。`, isError: true };
      if (result.isError) failedToolCalls += 1;
      messages.push({
        role: "tool",
        content: result.text,
        toolCallId: call.id,
        toolName: call.name,
        ...(result.isError ? { isError: true } : {}),
      });
    }
    toolCalls += calls.length;
  };

  for (let round = 1; ; round += 1) {
    const final = round > MAX_TOOL_ROUNDS || now() - startedAt >= ANSWER_AFTER_MS;
    const response = await request(final);
    const truncated = response.finishReason === "length";
    const complete = truncated ? response.text.replace(CUT_MARK, "") : response.text;
    const text = unwrapMarkdownFence(stripThinking(complete));
    const calls = final ? [] : (response.toolCalls ?? []);
    const reasoning = response.reasoning?.length ? { reasoning: response.reasoning } : {};
    if (calls.length > 0) {
      const recorded = calls.map(withObjectInput);
      messages.push({ role: "assistant", content: text, toolCalls: recorded, ...reasoning });
      await runTools(calls);
      continue;
    }

    const rendered = renderCitations(text, registry, turnId);
    if (!final && !sentBack && toolCalls === failedToolCalls && rendered.labels.length === 0) {
      sentBack = true;
      messages.push(
        { role: "assistant", content: text || "（没有内容）", ...reasoning },
        { role: "user", content: SEARCH_FIRST },
      );
      continue;
    }
    if (!rendered.text.trim()) throw new LibraryError("invalid-output");
    if (rendered.labels.length > 0) input.onStage("answering");
    const citations = await checkCitations(catalog, registry, rendered.labels, signal);
    // 查到一半才断开或被拒绝的要写上，中途恢复了的不写。
    const online = await withAbort(catalog.recheckOnline(startedAt), signal);
    return {
      answer: rendered.text.trim(),
      citations,
      coverage: {
        documents: coverage.documents,
        notReady: coverage.notReadyIds.length,
        missing: coverage.missingIds.length,
        changed: coverage.changedIds.length,
        listed: coverage.listed,
        ...online,
        ...(registry.partlyReadTables > 0 ? { incompleteTables: registry.partlyReadTables } : {}),
      },
      // 到了次数或时间上限才作答时，被省略的结果不能再查，数量可能不全。
      issue:
        truncated || (final && messages.some(isOmittedResult))
          ? { code: "content-truncated" }
          : null,
      model: response.model,
      requests,
      toolCalls,
      failedToolCalls,
    };
  }
}

/** 限流、超时这类错误隔一会儿再试一次。 */
async function generate(
  gateway: LibraryModelGateway,
  request: LibraryModelRequest,
): Promise<LibraryModelResponse> {
  const { signal } = request;
  try {
    return await withAbort(gateway.generate(request), signal);
  } catch (error) {
    signal.throwIfAborted();
    const code = libraryErrorCode(error);
    if (!code || !LIBRARY_TRANSIENT_ISSUES.has(code)) throw error;
    await delay(RETRY_DELAY_MS, undefined, { signal });
    return await withAbort(gateway.generate(request), signal);
  }
}

/** 参数不是 JSON 对象时，执行会报错让模型改正；带回的记录改成空对象，部分厂商不接受别的类型。 */
function withObjectInput(call: ToolCall): ToolCall {
  const valid = typeof call.input === "object" && call.input !== null && !Array.isArray(call.input);
  return valid ? call : { ...call, input: {} };
}
