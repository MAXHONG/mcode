import type { AssistantDb } from "./database.js";
import { updateDocument } from "./documentStore.js";
import type { AssistantParts } from "./parts.js";
import type { TaskMemory } from "./taskMemory.js";
import { ClaimLost, TaskStop } from "./taskStop.js";
import { findTask, isHeld, leaveTask, type TaskRow, updateTask } from "./taskStore.js";

/**
 * 一次认领：从接手到放开。读写库都先核对认领还是不是自己的；读和模型用 soft，点了停止马上中断；
 * 写请求用 hard，点了停止以后还等一会儿，免得留下说不清的结果。
 */
export class TaskSession {
  private readonly softStop = new AbortController();
  private readonly hardStop = new AbortController();
  private readonly startedAt = Date.now();
  private grace: NodeJS.Timeout | null = null;

  constructor(
    readonly parts: AssistantParts,
    readonly taskId: string,
    readonly memory: TaskMemory,
    private readonly claim: { token: string; claims: number },
  ) {}

  get soft(): AbortSignal {
    return this.softStop.signal;
  }

  get hard(): AbortSignal {
    return this.hardStop.signal;
  }

  read<T>(run: (db: AssistantDb, task: TaskRow) => T): Promise<T> {
    return this.run("read", run);
  }

  async save<T>(run: (db: AssistantDb, task: TaskRow) => T): Promise<T> {
    const result = await this.run("write", run);
    this.parts.notifier.changed();
    return result;
  }

  /**
   * 发出之前最后问一次，从库里重读。心跳停过太久的（电脑休眠过）也不算自己的了。isFollowing 是一处要几次请求
   * 才做得完的后几次：这时点了停止也做完这一处再停，不然文档里会留下空行这样的半成品。
   */
  permitted(
    consented: (db: AssistantDb, task: TaskRow) => boolean,
    isFollowing: boolean,
  ): Promise<boolean> {
    const now = Date.now();
    return this.parts.database.read((db) => {
      const task = findTask(db, this.taskId);
      return (
        task !== null &&
        this.owns(task) &&
        isHeld(task, now, this.parts.timings.claimStaleMs) &&
        task.state === "running" &&
        (isFollowing || (!this.soft.aborted && task.stop_requested === 0)) &&
        consented(db, task)
      );
    }, false);
  }

  /** 每一步、每一次请求模型之前：点了停止、换了人做、到了时间，都停在这里。 */
  async checkpoint(): Promise<void> {
    this.soft.throwIfAborted();
    const { stopRequested, workedMs } = await this.read((_db, task) => ({
      stopRequested: task.stop_requested === 1,
      workedMs: task.worked_ms + this.elapsed(),
    }));
    if (stopRequested) throw new TaskStop({ reason: "user" });
    if (workedMs > this.parts.timings.workLimitMs) throw new TaskStop({ reason: "time-limit" });
  }

  /** 正在读第几篇，给用户看进度。 */
  async noteReading(document: number): Promise<void> {
    const current = await this.read((_db, task) => task.reading_document);
    if (current !== document)
      await this.save((db, task) =>
        updateTask(db, task.id, { reading_document: document }, Date.now()),
      );
  }

  /** AI 看过多少，给用户看；没有变化时不写库。 */
  async saveReading(): Promise<void> {
    const changed = this.memory.record.changed(this.memory.conversation);
    if (changed.length === 0) return;
    await this.save((db) => {
      for (const { document, coverage } of changed)
        updateDocument(db, this.taskId, document, { reading: coverage });
    });
  }

  /** 在 save 里调用：任务停下、做完或等用户，不再由自己占着。 */
  leave(
    db: AssistantDb,
    task: TaskRow,
    columns: Parameters<typeof leaveTask>[2],
    now: number,
  ): void {
    leaveTask(db, task.id, { worked_ms: task.worked_ms + this.elapsed(), ...columns }, now);
  }

  /** 用户点了停止，或程序要退出。 */
  stop(reason: TaskStop | ClaimLost): void {
    if (this.soft.aborted) return;
    this.softStop.abort(reason);
    this.grace = setTimeout(() => this.hardStop.abort(reason), this.parts.timings.stopGraceMs);
    this.grace.unref();
  }

  end(): void {
    if (this.grace) clearTimeout(this.grace);
  }

  private elapsed(): number {
    return Math.max(0, Date.now() - this.startedAt);
  }

  private owns(task: TaskRow): boolean {
    return task.claimed_by === this.claim.token && task.claims === this.claim.claims;
  }

  private async run<T>(
    mode: "read" | "write",
    run: (db: AssistantDb, task: TaskRow) => T,
  ): Promise<T> {
    const result = await this.parts.database[mode]<{ value: T } | null>((db) => {
      const task = findTask(db, this.taskId);
      if (!task || !this.owns(task)) return null;
      return { value: run(db, task) };
    }, null);
    if (!result) throw new ClaimLost();
    return result.value;
  }
}
