import {
  LibraryError,
  type LibraryIssueCode,
  type McodeWorkspaceModelMessage,
} from "@mcode/shared";
import type { z } from "zod";
import { readModelJson, withRetryNote } from "#src/private-model/index.js";
import type { LibraryModelGateway } from "./catalog.js";
import type { ReadBudget } from "./documentChunks.js";
import type { PointCollector, ReadDocumentInput } from "./documentReaderResult.js";
import type { PromptContext } from "./readerPrompts.js";

const REQUEST_TIMEOUT_MS = 5 * 60_000;

/** 只影响当前这一块的失败。授权、限流、超时换一块也一样，不在此列。 */
const CHUNK_FAILURES: ReadonlySet<LibraryIssueCode> = new Set([
  "too-long",
  "invalid-output",
  "model-failed",
]);

type AskModel = <T>(messages: McodeWorkspaceModelMessage[], schema: z.ZodType<T>) => Promise<T>;

/** 整理一篇文档期间共用的东西。 */
export interface ReadSession {
  input: ReadDocumentInput;
  context: PromptContext;
  budget: ReadBudget;
  ask: AskModel;
  collector: PointCollector;
}

/**
 * 发一次请求并读出 JSON；格式不对时说明问题再试一次，仍不对抛 invalid-output。
 * 输出被截断时抛 too-long：截断的结果少了内容，只能由调用方把正文拆小重来。
 */
export function createAskModel(
  gateway: Pick<LibraryModelGateway, "generate">,
  maxOutputTokens: number,
  signal: AbortSignal,
): AskModel {
  return async (original, schema) => {
    let messages = original;
    for (let attempt = 1; ; attempt += 1) {
      const reply = await gateway.generate({
        purpose: "read",
        messages,
        maxOutputTokens,
        timeoutMs: REQUEST_TIMEOUT_MS,
        signal,
      });
      if (reply.finishReason === "length") throw new LibraryError("too-long", "output");
      const parsed = readModelJson(reply.text, schema);
      if (parsed.ok) return parsed.value;
      if (attempt === 2) throw new LibraryError("invalid-output");
      messages = withRetryNote(original, parsed.reason);
    }
  };
}

/** 可以跳过这一块继续时返回错误码；其他错误（包括取消）返回 null，必须向上抛。 */
export function chunkFailureCode(error: unknown): LibraryIssueCode | null {
  return error instanceof LibraryError && CHUNK_FAILURES.has(error.code) ? error.code : null;
}
