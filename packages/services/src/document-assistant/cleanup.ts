import { ASSISTANT_LIMITS } from "@mcode/shared";
import { type AssistantDb, statement } from "./database.js";
import { failureFields } from "./failure.js";
import { clearOriginals } from "./originals.js";
import type { AssistantParts } from "./parts.js";
import { type CardRow } from "./planStore.js";
import type { TaskRunner } from "./taskRunner.js";
import { stopTask, type TaskRow } from "./taskStore.js";

const DAY_MS = 24 * 60 * 60_000;

/** 定期清理：到期的原值、等了太久的卡片、已经移除的账号。没有用过时不起定时器。 */
export class Cleaner {
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<void> | null = null;
  private closed = false;

  constructor(
    private readonly parts: AssistantParts,
    private readonly runner: TaskRunner,
  ) {}

  /** 打开了库时调用，换过数据目录会再来一次。 */
  start(): void {
    if (this.closed) return;
    void this.run();
    if (this.timer) return;
    this.timer = setInterval(() => void this.run(), this.parts.timings.cleanupMs);
    this.timer.unref();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.current;
  }

  private run(): Promise<void> {
    this.current ??= this.clean()
      .catch((error: unknown) => {
        this.parts.logger.warn(
          undefined,
          "document assistant cleanup failed",
          failureFields(error),
        );
      })
      .finally(() => {
        this.current = null;
      });
    return this.current;
  }

  private async clean(): Promise<void> {
    const { database, notifier } = this.parts;
    const accounts = await this.accountsLeft();
    const cleaned = await database.write((db) => {
      const now = Date.now();
      return [...clearExpired(db, now), ...(accounts ? removeAccounts(db, accounts) : [])];
    }, []);
    if (cleaned.length === 0) return;
    await database.scrub();
    this.runner.forget(new Set(cleaned));
    notifier.changed();
  }

  /** 读不到名单时什么都不删：不能把暂时出错当成账号移除了。 */
  private async accountsLeft(): Promise<Set<string> | null> {
    try {
      const accounts = await this.parts.editing.accounts();
      return new Set(accounts.map(({ connector, accountId }) => accountKey(connector, accountId)));
    } catch (error) {
      this.parts.logger.warn(undefined, "document assistant accounts unread", failureFields(error));
      return null;
    }
  }
}

const accountKey = (connector: string, accountId: string) => `${connector} ${accountId}`;

const IDLE = "state NOT IN ('reading', 'running')";

/** 返回清过的任务。 */
function clearExpired(db: AssistantDb, now: number): string[] {
  const before = now - ASSISTANT_LIMITS.originalsDays * DAY_MS;
  const waiting = statement(
    db,
    `SELECT c.* FROM cards c JOIN tasks t ON t.id = c.task_id
    WHERE c.state = 'open' AND t.state = 'waiting' AND c.created_at < ?`,
  ).all(before) as unknown as CardRow[];
  for (const { task_id: id } of waiting) stopTask(db, id, { reason: "time-limit" }, now);
  // 只出过计划、没有同意过的，里面也有文档的内容，从最后一次变化算起。
  const expired = statement(
    db,
    `SELECT * FROM tasks WHERE ${IDLE} AND (originals_until < :now
      OR (originals_until IS NULL AND updated_at < :before AND EXISTS
        (SELECT 1 FROM cards WHERE task_id = tasks.id AND body <> '')))`,
  ).all({ now, before }) as unknown as TaskRow[];
  const ids = [
    ...new Set([...waiting.map(({ task_id: id }) => id), ...expired.map(({ id }) => id)]),
  ];
  for (const id of ids) clearOriginals(db, id, now);
  return ids;
}

/** 账号移除后，用过它的任务、账本和原值一起删；对话里没有别的任务了，对话也删。 */
function removeAccounts(db: AssistantDb, left: ReadonlySet<string>): string[] {
  const used = statement(
    db,
    `SELECT connector, account_id AS accountId, task_id AS taskId FROM task_documents
      WHERE role = 'target' AND account_id IS NOT NULL
    UNION SELECT connector, account_id, NULL FROM page_accounts
    UNION SELECT connector, account_id, NULL FROM first_uses`,
  ).all() as Array<{ connector: string; accountId: string; taskId: string | null }>;
  const gone = used.filter(
    ({ connector, accountId }) => !left.has(accountKey(connector, accountId)),
  );
  for (const { connector, accountId, taskId } of gone) {
    if (taskId) statement(db, "DELETE FROM tasks WHERE id = ?").run(taskId);
    for (const table of ["page_accounts", "first_uses"])
      db.prepare(`DELETE FROM ${table} WHERE connector = ? AND account_id = ?`).run(
        connector,
        accountId,
      );
  }
  if (gone.length > 0)
    statement(
      db,
      "DELETE FROM threads WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE thread_id = threads.id)",
    ).run();
  return gone.flatMap(({ taskId }) => taskId ?? []);
}
