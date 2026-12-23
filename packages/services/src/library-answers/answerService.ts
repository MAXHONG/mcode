import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  LIBRARY_LIMITS,
  LibraryError,
  libraryErrorCode,
  type LibraryCitation,
  type LibraryIssueCode,
  type LibraryTurnStage,
} from "@mcode/shared";
import type {
  LibraryCatalog,
  LibraryModelGateway,
  LibraryModelInfo,
} from "#src/library/catalog.js";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import { runAnswerLoop } from "./answerLoop.js";
import { AnswersDatabase } from "./answersDatabase.js";
import { AnswerStore } from "./answerStore.js";
import {
  LIBRARY_ANSWERS_BROADCAST_CHANNEL,
  type ILibraryAnswerService,
  type LibraryLookup,
} from "./contract.js";
import { createLibraryLookup } from "./lookup.js";

const HEARTBEAT_MS = 20_000;
/** 超过这么久没有心跳，说明回答它的进程已经退出。 */
const STALE_AFTER_MS = 2 * 60_000;
const TURN_TIMEOUT_MS = 12 * 60_000;
const ANSWER_AFTER_MS = 8 * 60_000;

const idSchema = z.string().min(1).max(100);
const askSchema = z.strictObject({
  conversationId: idSchema.nullable(),
  question: z.string().trim().min(1).max(LIBRARY_LIMITS.maxQuestionChars),
});

export interface LibraryAnswersDeps {
  catalog: LibraryCatalog;
  gateway: LibraryModelGateway;
  /** 资料库目录；answers.sqlite 放在里面。 */
  dataDir(): string;
  broadcast(channel: string, payload: { conversationId: string }): void;
  logger?: ServiceLogger;
  now?: () => number;
}

export interface LibraryAnswers {
  service: ILibraryAnswerService;
  /** 供收件箱起草回复时查资料；只在进程内使用。 */
  lookup: LibraryLookup;
  /** 停止全部回答和查询并关闭数据库；未完成的轮次标为 interrupted。 */
  disposeAllAndWait(): Promise<void>;
}

interface ActiveTurn {
  conversationId: string;
  controller: AbortController;
  done: Promise<void>;
}

export function createLibraryAnswers(deps: LibraryAnswersDeps): LibraryAnswers {
  const { catalog, gateway } = deps;
  const logger = deps.logger ?? createServiceLogger("library-answers");
  const now = deps.now ?? Date.now;
  const owner = randomUUID();
  const active = new Map<string, ActiveTurn>();
  const lookup = createLibraryLookup({ catalog, gateway, now, logger });
  const database = new AnswersDatabase(deps.dataDir, {
    opened: (db) => interruptStale(new AnswerStore(db, owner, now)),
    idle: () => Promise.all([...active.values()].map((turn) => turn.done)),
  });
  let staleTimer: NodeJS.Timeout | null = null;
  let disposed = false;

  const notify = (conversationId: string) => {
    try {
      deps.broadcast(LIBRARY_ANSWERS_BROADCAST_CHANNEL, { conversationId });
    } catch {
      // 广播只提醒界面重新读取，发不出去不影响已经保存的结果。
      logger.warn(undefined, "资料库问答广播失败");
    }
  };

  const openStore = async () => new AnswerStore(await database.open(), owner, now);

  /**
   * 结束已经没有进程在回答的轮次。上次退出可能就在刚才，心跳还没过期，
   * 因此还有别的进程的轮次时，到期再查一次。
   */
  function interruptStale(store: AnswerStore): void {
    if (staleTimer) clearTimeout(staleTimer);
    staleTimer = null;
    let nextCheck = Infinity;
    for (const turn of store.listRunning()) {
      if (turn.owner === owner && active.has(turn.id)) continue;
      const remaining = turn.heartbeatAt + STALE_AFTER_MS - now();
      if (remaining >= 0) {
        nextCheck = Math.min(nextCheck, remaining);
        continue;
      }
      const conversationId = store.finishTurn(turn.id, {
        status: "failed",
        issue: { code: "interrupted" },
      });
      if (conversationId === null) continue;
      logger.info(undefined, "资料库问答已中断", { turnId: turn.id });
      notify(conversationId);
    }
    if (disposed || nextCheck === Infinity) return;
    staleTimer = setTimeout(() => {
      try {
        interruptStale(store);
      } catch (error) {
        logger.warn(undefined, "检查中断的资料库问答失败", { code: codeOf(error) });
      }
    }, nextCheck + 1_000);
    staleTimer.unref();
  }

  async function runTurn(
    store: AnswerStore,
    turn: { turnId: string; conversationId: string; question: string; model: LibraryModelInfo },
    controller: AbortController,
  ): Promise<void> {
    const { turnId, conversationId } = turn;
    const { signal } = controller;
    const startedAt = now();
    const deadline = setTimeout(
      () => controller.abort(new LibraryError("model-timeout")),
      TURN_TIMEOUT_MS,
    );
    const heartbeat = setInterval(() => {
      try {
        // 被别的进程取消、删除或判为中断后，这里的结果已经没有地方保存。
        if (!store.heartbeat(turnId)) controller.abort(new LibraryError("interrupted"));
      } catch (error) {
        logger.warn(undefined, "资料库问答心跳写入失败", { turnId, code: codeOf(error) });
      }
    }, HEARTBEAT_MS);
    deadline.unref();
    heartbeat.unref();
    try {
      const earlier = store.getConversation(conversationId)?.turns ?? [];
      const outcome = await runAnswerLoop(
        { catalog, gateway, now },
        {
          turnId,
          question: turn.question,
          earlier: earlier.filter((item) => item.id !== turnId),
          model: turn.model,
          answerAfterMs: ANSWER_AFTER_MS,
          signal,
          onStage: (stage: LibraryTurnStage) => {
            if (store.setStage(turnId, stage)) notify(conversationId);
          },
        },
      );
      const { answer, citations, coverage, issue, model } = outcome;
      const saved = store.finishTurn(turnId, {
        status: "done",
        answer,
        citations,
        coverage,
        issue,
        model,
      });
      if (saved === null) return;
      notify(conversationId);
      requestReading(turnId, citations);
      logger.info(undefined, "资料库问答完成", {
        turnId,
        requests: outcome.requests,
        toolCalls: outcome.toolCalls,
        failedToolCalls: outcome.failedToolCalls,
        citations: citations.length,
        durationMs: now() - startedAt,
        ...(issue ? { code: issue.code } : {}),
      });
    } catch (error) {
      const code = codeOf(signal.aborted ? signal.reason : error);
      // 取消和删除时记录已经先改好，这里不会再写入，也不广播。
      if (store.finishTurn(turnId, { status: "failed", issue: { code } }) === null) return;
      notify(conversationId);
      logger.warn(undefined, "资料库问答失败", { turnId, code, durationMs: now() - startedAt });
    } finally {
      clearTimeout(deadline);
      clearInterval(heartbeat);
    }
  }

  /** 被引用到的在线文档多半还会再问到，优先整理。排不上队不影响已经保存的答案。 */
  function requestReading(turnId: string, citations: readonly LibraryCitation[]): void {
    const ids = [...new Set(citations.map(({ documentId }) => documentId))];
    if (ids.length === 0) return;
    catalog.requestReading(ids).catch((error: unknown) => {
      logger.warn(undefined, "资料库问答请求整理失败", { turnId, code: codeOf(error) });
    });
  }

  function startTurn(
    store: AnswerStore,
    turn: { turnId: string; conversationId: string; question: string; model: LibraryModelInfo },
  ): void {
    const controller = new AbortController();
    const done = runTurn(store, turn, controller)
      .catch((error: unknown) => {
        // 结果没能写进数据库：不再有心跳，到期后会被标为中断。
        logger.error(undefined, "资料库问答结果保存失败", {
          turnId: turn.turnId,
          code: codeOf(error),
        });
      })
      .finally(() => active.delete(turn.turnId));
    active.set(turn.turnId, { conversationId: turn.conversationId, controller, done });
  }

  const service: ILibraryAnswerService = {
    async ask(input) {
      const { conversationId, question } = parseInput(askSchema, input);
      if (disposed) throw new LibraryError("interrupted");
      const model = await stable(() => gateway.describe("answer"));
      if (!model.supportsToolCall) throw new LibraryError("model-no-tools");
      return stable(async () => {
        const store = await openStore();
        // 等待期间可能已经开始退出，不能再启动新的回答。
        if (disposed) throw new LibraryError("interrupted");
        interruptStale(store);
        const created = store.createTurn({ conversationId, question, model: model.ref });
        startTurn(store, { ...created, question, model });
        notify(created.conversationId);
        return created;
      });
    },

    async cancelTurn(turnId) {
      const id = parseInput(idSchema, turnId);
      await stable(async () => {
        const store = await openStore();
        const conversationId = store.finishTurn(id, { status: "cancelled" });
        active.get(id)?.controller.abort(new LibraryError("interrupted"));
        if (conversationId === null) return;
        logger.info(undefined, "资料库问答已取消", { turnId: id });
        notify(conversationId);
      });
    },

    listConversations: () => stable(async () => (await openStore()).listConversations()),

    async getConversation(id) {
      const conversationId = parseInput(idSchema, id);
      return stable(async () => (await openStore()).getConversation(conversationId));
    },

    async removeConversation(id) {
      const conversationId = parseInput(idSchema, id);
      await stable(async () => {
        const store = await openStore();
        const removed = store.removeConversation(conversationId);
        for (const turn of active.values())
          if (turn.conversationId === conversationId)
            turn.controller.abort(new LibraryError("interrupted"));
        if (removed) notify(conversationId);
      });
    },
  };

  return {
    service,
    lookup,
    async disposeAllAndWait() {
      disposed = true;
      for (const turn of active.values()) turn.controller.abort(new LibraryError("interrupted"));
      await Promise.all([lookup.close(), ...[...active.values()].map((turn) => turn.done)]);
      if (staleTimer) clearTimeout(staleTimer);
      await database.close();
    },
  };

  /** 对外只抛 LibraryError；数据库等内部错误的原文留在日志里。 */
  async function stable<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (libraryErrorCode(error)) throw error;
      logger.error(undefined, "资料库问答内部错误", { name: errorName(error) });
      throw new LibraryError("internal");
    }
  }
}

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new LibraryError("invalid-request");
  return parsed.data;
}

function codeOf(error: unknown): LibraryIssueCode {
  return libraryErrorCode(error) ?? "internal";
}

/** 错误原文可能带有路径或正文，日志只记类型。 */
function errorName(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.name : typeof error;
}
