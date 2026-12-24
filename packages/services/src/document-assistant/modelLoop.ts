import { setTimeout as delay } from "node:timers/promises";
import {
  connectorErrorCode,
  libraryErrorCode,
  type McodeWorkspaceModelMessage,
} from "@mcode/shared";
import {
  LIBRARY_TRANSIENT_ISSUES,
  type LibraryModelInfo,
  type LibraryModelRequest,
  type LibraryModelResponse,
} from "#src/library/catalog.js";
import { untilAborted } from "./abort.js";
import { documentProblem } from "./documentProblem.js";
import {
  inputLimit,
  omitOldResults,
  outputLimit,
  resultLimit,
  totalTokens,
  wholeLimit,
} from "./messageBudget.js";
import type { TaskSession } from "./taskSession.js";
import { isDocumentIssue, TaskStop } from "./taskStop.js";
import { updateTask } from "./taskStore.js";
import { ToolInputError } from "./toolInput.js";
import { type ToolName, toolList } from "./toolSchemas.js";

/** 一次任务最多请求模型这么多轮；接着做、说新的话时重新数。 */
const MAX_ROUNDS = 60;
const MAX_CALLS = 16;
const REQUEST_TIMEOUT_MS = 5 * 60_000;
const RETRY_DELAY_MS = 3_000;

type Asked = Pick<LibraryModelRequest, "tools" | "thinking">;

/** 问一次模型。每一次都记轮数；限流、超时隔一会儿再试一次。 */
export async function askModel(
  session: TaskSession,
  messages: McodeWorkspaceModelMessage[],
  { tools = [], thinking }: Asked,
): Promise<LibraryModelResponse> {
  const { gateway } = session.parts;
  const signal = session.soft;
  await session.checkpoint();
  const model = await untilAborted(gateway.describe("assist"), signal);
  await noteRound(session, model);
  let limit = inputLimit(model, tools);
  let retried = false;
  for (;;) {
    omitOldResults(messages, limit);
    const request: LibraryModelRequest = {
      purpose: "assist",
      messages: [...messages],
      ...(tools.length > 0 ? { tools } : {}),
      maxOutputTokens: outputLimit(model),
      timeoutMs: REQUEST_TIMEOUT_MS,
      signal,
      ...(thinking ? { thinking } : {}),
    };
    try {
      return await untilAborted(gateway.generate(request), signal);
    } catch (error) {
      signal.throwIfAborted();
      const code = libraryErrorCode(error);
      if (code === "too-long") {
        // 按字数估的可能偏小；再收紧一些，直到没有能省略的。
        limit = Math.floor(totalTokens(messages) * 0.6);
        if (!omitOldResults(messages, limit)) throw error;
      } else if (!retried && code && LIBRARY_TRANSIENT_ISSUES.has(code)) {
        retried = true;
        await delay(RETRY_DELAY_MS, undefined, { signal });
      } else throw error;
    }
  }
}

function noteRound(session: TaskSession, { ref }: LibraryModelInfo): Promise<void> {
  return session.save((db, task) => {
    if (task.rounds >= MAX_ROUNDS) throw new TaskStop({ reason: "time-limit" });
    updateTask(
      db,
      task.id,
      { rounds: task.rounds + 1, provider_id: ref.providerId, model_id: ref.modelId },
      Date.now(),
    );
  });
}

type Answered<Result> = { end: Result } | { again: string };

/** 一个工具的结果最多多长；wholeTokens 只给 read_whole 用。 */
export interface ResultRoom {
  maxChars: number;
  wholeTokens: number;
}

interface ToolLoop<Result> {
  tools: readonly ToolName[];
  thinking: NonNullable<LibraryModelRequest["thinking"]>;
  /** 每一轮开始之前，例如把用户刚说的话加进去。 */
  beforeRound?(messages: McodeWorkspaceModelMessage[]): Promise<void>;
  /** 模型回应过以后，这时对话里的内容它都看过。 */
  onResponse?(): Promise<void>;
  /** 返回给模型看的文字；end 有值时这一轮以后就结束。 */
  run(name: ToolName, input: unknown, room: ResultRoom): Promise<{ text: string; end?: Result }>;
  /** 模型不再调用工具、直接说话。返回字符串时退回去让它接着做。 */
  onText(text: string): Answered<Result> | Promise<Answered<Result>>;
}

/** 模型和工具一来一回，直到有结果。一轮的消息做完才一起加进去，停在一半时不会留下没有结果的调用。 */
export async function runToolLoop<Result>(
  session: TaskSession,
  messages: McodeWorkspaceModelMessage[],
  loop: ToolLoop<Result>,
): Promise<Result> {
  const tools = toolList(loop.tools);
  for (;;) {
    await loop.beforeRound?.(messages);
    const response = await askModel(session, messages, { tools, thinking: loop.thinking });
    await loop.onResponse?.();
    const text = withoutThinking(response.text);
    const reasoning = response.reasoning?.length ? { reasoning: response.reasoning } : {};
    const calls = response.toolCalls ?? [];
    if (calls.length === 0) {
      const outcome = await loop.onText(text);
      messages.push({ role: "assistant", content: text || "（没有内容）", ...reasoning });
      if ("end" in outcome) return outcome.end;
      messages.push({ role: "user", content: outcome.again });
      continue;
    }
    const model = await session.parts.gateway.describe("assist");
    const limit = inputLimit(model, tools);
    const wholes = calls.filter(({ name }) => name === ("read_whole" satisfies ToolName)).length;
    const room: ResultRoom = {
      maxChars: resultLimit(limit, Math.min(calls.length, MAX_CALLS)),
      wholeTokens: wholeLimit(messages, limit, Math.min(wholes, MAX_CALLS)),
    };
    const round: McodeWorkspaceModelMessage[] = [
      { role: "assistant", content: text, toolCalls: calls.map(withObjectInput), ...reasoning },
    ];
    let ended: { result: Result } | null = null;
    for (const [position, call] of calls.entries()) {
      session.soft.throwIfAborted();
      const isEnded = ended !== null;
      const result: CallResult<Result> = await runCall(loop, call, { position, room, isEnded });
      if (result.end !== undefined) ended = { result: result.end };
      const message: McodeWorkspaceModelMessage = {
        role: "tool",
        content: result.text,
        toolCallId: call.id,
        toolName: call.name,
        ...(result.isError ? { isError: true } : {}),
      };
      session.memory.record.attach(message);
      round.push(message);
    }
    messages.push(...round);
    if (ended) return ended.result;
  }
}

type ToolCall = NonNullable<LibraryModelResponse["toolCalls"]>[number];
interface CallResult<Result> {
  text: string;
  end?: Result;
  isError?: true;
}

async function runCall<Result>(
  loop: ToolLoop<Result>,
  call: ToolCall,
  { position, room, isEnded }: { position: number; room: ResultRoom; isEnded: boolean },
): Promise<CallResult<Result>> {
  const refuse = (text: string) => ({ text, isError: true as const });
  if (isEnded) return refuse("已经交给用户了，这一个没有执行。");
  if (position >= MAX_CALLS) return refuse(`一次最多调用 ${MAX_CALLS} 个工具，这一个没有执行。`);
  // 名单由阶段决定；编出来的、别的阶段的工具名都到不了执行的地方。
  const name = loop.tools.find((tool) => tool === call.name);
  if (!name) return refuse(`现在没有这个工具。能用的：${loop.tools.join("、")}。`);
  try {
    return await loop.run(name, call.input, room);
  } catch (error) {
    if (error instanceof ToolInputError) return refuse(error.message);
    if (isDocumentIssue(error))
      return refuse(`这份文档读不了：${documentProblem(error.code)}。不要再试，照实告诉用户。`);
    if (connectorErrorCode(error) === "conflict") return refuse(DOCUMENT_CHANGING);
    throw error;
  }
}

const DOCUMENT_CHANGING =
  "这份文档一直有人在改，没有读全。可以再试一次；还不行就告诉用户过一会儿再来。";

/** 有的模型把思考写在正文里，用户不用看到。 */
export function withoutThinking(text: string): string {
  return (text.split(/<\/think>/iu).at(-1) ?? "").trim();
}

/** 参数不是对象时执行会报错让模型改；带回去的记录改成空对象，有的厂商不接受别的类型。 */
function withObjectInput(call: ToolCall): ToolCall {
  const isObject = typeof call.input === "object" && call.input !== null;
  return isObject && !Array.isArray(call.input) ? call : { ...call, input: {} };
}
