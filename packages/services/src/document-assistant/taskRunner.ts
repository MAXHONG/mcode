import { randomUUID } from "node:crypto";
import { type AssistantStop, ConnectorError, LibraryError } from "@mcode/shared";
import type { AssistantDb } from "./database.js";
import { listDocuments } from "./documentStore.js";
import { failureFields } from "./failure.js";
import { listChanges } from "./ledgerStore.js";
import type { AssistantParts } from "./parts.js";
import { runPlanStage } from "./planStage.js";
import { currentCard } from "./planStore.js";
import { ReadingGrantNeeded } from "./readingGrant.js";
import { newMemory, type TaskMemory } from "./taskMemory.js";
import { TaskSession } from "./taskSession.js";
import { ClaimLost, TaskStop, toTaskStop } from "./taskStop.js";
import { claimTask, findTask, isHeld, keepClaim, type TaskRow } from "./taskStore.js";
import { runUndoStage } from "./undoStage.js";
import { runWriteStage } from "./writeStage.js";

/** 等用户的几个任务，读到的编号和说过的话留在内存里；太多时丢掉最早的，之后重新读。 */
const MAX_MEMORIES = 5;

/** 在这个进程里做任务。认领写在库里，所以别的进程不会同时做同一个。 */
export class TaskRunner {
  /** 这个进程的认领值。 */
  readonly token = randomUUID();
  private readonly sessions = new Map<string, TaskSession>();
  private readonly working = new Map<string, Promise<void>>();
  private readonly memories = new Map<string, TaskMemory>();
  private heartbeat: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(private readonly parts: AssistantParts) {}

  /**
   * 在事务里调用：没有进程在做时由自己接手，提交以后再 start。别的进程正在做时返回 false，它会看到库里的
   * 变化。
   */
  claim(db: AssistantDb, taskId: string, now: number): boolean {
    const task = findTask(db, taskId);
    if (!task || this.closed) return false;
    if (task.claimed_by !== null && isHeld(task, now, this.parts.timings.claimStaleMs))
      return false;
    claimTask(db, taskId, this.token, now);
    return true;
  }

  start(task: Pick<TaskRow, "id" | "claims">): void {
    if (this.closed) return;
    const known = this.memories.get(task.id);
    // 中间有别的进程做过的话，内存里记着的已经不是最新的。
    const memory = known && known.claims + 1 === task.claims ? known : newMemory(task.claims);
    memory.claims = task.claims;
    this.memories.delete(task.id);
    const session = new TaskSession(this.parts, task.id, memory, {
      token: this.token,
      claims: task.claims,
    });
    this.sessions.set(task.id, session);
    this.beat();
    // 停下以后马上又接着做时，等上一次收完尾再开始。
    const previous = this.working.get(task.id) ?? Promise.resolve();
    const work = previous
      .then(() => this.run(session))
      .finally(() => {
        if (this.sessions.get(task.id) === session) this.sessions.delete(task.id);
        if (this.working.get(task.id) === work) this.working.delete(task.id);
      });
    this.working.set(task.id, work);
  }

  /** 停止标记已经写进库；在这个进程里做的不用等下一次心跳。 */
  stop(taskId: string): void {
    this.sessions.get(taskId)?.stop(new TaskStop({ reason: "user" }));
  }

  /** 等这个进程里做着的停下来。 */
  async whenIdle(taskId: string): Promise<void> {
    await this.working.get(taskId);
  }

  /** 对话删掉了、原值清掉了：内存里的也不留。null 是全部。 */
  forget(taskIds: ReadonlySet<string> | null): void {
    for (const id of taskIds ?? this.memories.keys()) this.memories.delete(id);
    this.parts.shownRows.drop(taskIds);
  }

  /** 不再发出新的，等手上这一次平台请求有结果。 */
  async disposeAllAndWait(): Promise<void> {
    this.closed = true;
    for (const session of this.sessions.values())
      session.stop(new TaskStop({ reason: "interrupted" }));
    await Promise.all(this.working.values());
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private async run(session: TaskSession): Promise<void> {
    const { taskId, memory } = session;
    try {
      const task = await session.read((_db, row) => row);
      if (task.state === "reading") await runPlanStage(session);
      else if (task.undoing) await runUndoStage(session);
      else await runWriteStage(session);
    } catch (error) {
      await this.conclude(session, session.soft.aborted ? session.soft.reason : error);
    } finally {
      session.end();
      memory.book.forget();
      await this.settle(taskId, memory).catch((error: unknown) => {
        this.parts.logger.warn(undefined, "document assistant task not settled", {
          taskId,
          ...failureFields(error),
        });
      });
    }
  }

  /** 停在两步之间，写明原因。已经不归自己做的，什么都不写。 */
  private async conclude(session: TaskSession, cause: unknown): Promise<void> {
    if (cause instanceof ClaimLost) return;
    const stop = this.toStop(session.taskId, cause);
    try {
      await session.save((db, task) => {
        const now = Date.now();
        // 读到一半断开的，写明是在读哪一篇。
        if (stop.reason === "connector" && stop.document === null) {
          const reading = listDocuments(db, task.id).find(
            ({ number }) => number === task.reading_document,
          );
          stop.document = reading?.title ?? null;
        }
        // 卡片等着的时候问了一句又点停止，是不等这句回答了，卡片还在。
        const isCardBack =
          stop.reason === "user" && task.state === "reading" && currentCard(db, task.id) !== null;
        session.leave(
          db,
          task,
          isCardBack
            ? { state: "waiting" }
            : { state: "stopped", stop: JSON.stringify(stop), finished_at: now },
          now,
        );
      });
    } catch (error) {
      if (error instanceof ClaimLost) return;
      // 库写不进去：心跳停掉以后，下一个读到它的会改成停住。
      this.parts.logger.error(undefined, "document assistant stop not saved", {
        taskId: session.taskId,
        ...failureFields(error),
      });
    }
  }

  private toStop(taskId: string, cause: unknown): AssistantStop {
    if (cause instanceof TaskStop) return cause.stop;
    this.parts.logger.warn(undefined, "document assistant task failed", {
      taskId,
      ...failureFields(cause),
    });
    if (cause instanceof ConnectorError || cause instanceof LibraryError)
      return toTaskStop(cause, cause instanceof ReadingGrantNeeded ? cause.document.title : null)
        .stop;
    return { reason: "interrupted" };
  }

  /**
   * 做完以后让资料库知道改过的几篇有更新。整理过的才请它重新整理：整理用的可能是另一家的模型，只登记了标题的，用户
   * 没有同意过把整篇发给它。读不到也不影响这次的结果。
   */
  async refreshLibrary(taskId: string): Promise<void> {
    const { catalog, database, logger } = this.parts;
    try {
      const libraryIds = await database.read((db) => changedInLibrary(db, taskId), []);
      for (const documentId of libraryIds) {
        if (this.closed) return;
        await catalog.readSection({ documentId, maxChars: 1 });
        const status = (await catalog.getDocument(documentId))?.status;
        if (status === "ready" || status === "partial") await catalog.requestReading([documentId]);
      }
    } catch (error) {
      logger.warn(undefined, "document assistant library not refreshed", failureFields(error));
    }
  }

  /** 还要接着和用户说的留着内存，做完的不留。 */
  private async settle(taskId: string, memory: TaskMemory): Promise<void> {
    const { database, notifier } = this.parts;
    notifier.changed();
    const state = await database.read((db) => findTask(db, taskId)?.state, undefined);
    if (state === "waiting" || state === "stopped") {
      this.memories.set(taskId, memory);
      for (const id of this.memories.keys()) {
        if (this.memories.size <= MAX_MEMORIES) break;
        this.memories.delete(id);
      }
    }
    // 不等它：用户可能马上要退回，不能被资料库的读取挡住。
    if (state === "done") void this.refreshLibrary(taskId);
  }

  private beat(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      if (this.sessions.size === 0 && this.heartbeat) {
        clearInterval(this.heartbeat);
        this.heartbeat = null;
      }
      for (const session of this.sessions.values()) void this.keep(session);
    }, this.parts.timings.heartbeatMs);
    this.heartbeat.unref();
  }

  private async keep(session: TaskSession): Promise<void> {
    try {
      const kept = await this.parts.database.write(
        (db) => keepClaim(db, session.taskId, this.token, Date.now()),
        null,
      );
      if (this.sessions.get(session.taskId) !== session) return;
      if (!kept) session.stop(new ClaimLost());
      else if (kept.stopRequested) session.stop(new TaskStop({ reason: "user" }));
    } catch (error) {
      // 写不进心跳时继续做：发出之前还会从库里核对，太久没有心跳就不发了。
      this.parts.logger.warn(
        undefined,
        "document assistant heartbeat failed",
        failureFields(error),
      );
    }
  }
}

function changedInLibrary(db: AssistantDb, taskId: string): string[] {
  const changed = new Set(
    listChanges(db, taskId).flatMap(({ state, document }) =>
      state === "ready" || state === "skipped" ? [] : [document],
    ),
  );
  return listDocuments(db, taskId).flatMap(({ number, library_id: id }) =>
    id !== null && changed.has(number) ? [id] : [],
  );
}
