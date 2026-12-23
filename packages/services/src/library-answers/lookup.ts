import { randomUUID } from "node:crypto";
import { LIBRARY_LIMITS, LibraryError, libraryErrorCode } from "@mcode/shared";
import type { LibraryCatalog, LibraryModelGateway } from "#src/library/catalog.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { runAnswerLoop } from "./answerLoop.js";
import { numberCitations } from "./citations.js";
import type { LibraryLookup, LibraryLookupResult } from "./contract.js";
import { clipText } from "./resultText.js";

/** 有人在等回复草稿，查不完就用已经查到的作答。 */
const LOOKUP_TIMEOUT_MS = 90_000;
const ANSWER_AFTER_MS = 45_000;

interface LookupDependencies {
  catalog: LibraryCatalog;
  gateway: LibraryModelGateway;
  now(): number;
  logger: ServiceLogger;
}

/**
 * 查一次资料，不保存。问题可能是从同事消息里归纳出来的，不是用户亲自提的，
 * 因此引用到的文档也不会像问答那样排队整理。
 */
export function createLibraryLookup(
  deps: LookupDependencies,
): LibraryLookup & { close(): Promise<void> } {
  const { catalog, gateway, now, logger } = deps;
  const closing = new AbortController();
  const active = new Set<Promise<unknown>>();

  async function answer(question: string, signal: AbortSignal): Promise<LibraryLookupResult> {
    signal.throwIfAborted();
    const model = await gateway.describe("answer");
    if (!model.supportsToolCall) throw new LibraryError("model-no-tools");
    const outcome = await runAnswerLoop(
      { catalog, gateway, now },
      {
        turnId: randomUUID(),
        question,
        earlier: [],
        model,
        answerAfterMs: ANSWER_AFTER_MS,
        signal,
        onStage: () => undefined,
      },
    );
    const { citations } = outcome;
    return { text: numberCitations(outcome.answer), citations, empty: citations.length === 0 };
  }

  return {
    async lookup(input) {
      const question = clipText(input.question.trim(), LIBRARY_LIMITS.maxQuestionChars);
      if (!question) throw new LibraryError("invalid-request");
      const deadline = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
      const signal = AbortSignal.any([input.signal, closing.signal, deadline]);
      const startedAt = now();
      const work = answer(question, signal);
      active.add(work);
      try {
        const result = await work;
        logger.info(undefined, "资料库查询完成", {
          citations: result.citations.length,
          durationMs: now() - startedAt,
        });
        return result;
      } catch (error) {
        input.signal.throwIfAborted();
        const code = closing.signal.aborted
          ? "interrupted"
          : deadline.aborted
            ? "model-timeout"
            : (libraryErrorCode(error) ?? "internal");
        logger.warn(undefined, "资料库查询失败", { code, durationMs: now() - startedAt });
        throw new LibraryError(code);
      } finally {
        active.delete(work);
      }
    },

    async close() {
      closing.abort(new LibraryError("interrupted"));
      await Promise.allSettled(active);
    },
  };
}
