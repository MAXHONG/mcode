import type { InboxIssue, InboxSettings } from "@mcode/shared";
import type { InboxDb } from "./database.js";
import { requestTriage } from "./itemTriage.js";
import { dropOrphanJobs, enqueue } from "./jobStore.js";

/** 指定模型时只补最近几天还没处理完的，更早的多半已经在别处处理了。 */
const BACKFILL_MS = 3 * 24 * 60 * 60_000;

/** 设置改了，在同一个写事务里清空或补上队列。正在做的任务的认领随之失效。 */
export function applyQueueSettings(
  db: InboxDb,
  before: InboxSettings,
  after: InboxSettings,
  now: number,
): void {
  if (before.model && !after.model) stopEverything(db);
  else if (after.model && !sameModel(before.model, after.model)) {
    db.prepare("UPDATE jobs SET claimed_by = NULL, claimed_at = NULL").run();
    runNow(db, now);
    fillIn(db, now);
  } else if (after.dailyRequestLimit > before.dailyRequestLimit) runNow(db, now);

  if (before.dailyDigest && !after.dailyDigest) dropDailyDigests(db);
  // 重新打开时从今天算起，关着的那几天不补。
  if (!before.dailyDigest && after.dailyDigest)
    db.prepare(
      `UPDATE conversations SET digest_through = MAX(COALESCE(digest_through, 0), ?)
      WHERE mode = 'followed'`,
    ).run(new Date(now).setHours(0, 0, 0, 0));
}

function sameModel(a: InboxSettings["model"], b: InboxSettings["model"]): boolean {
  return a?.providerId === b?.providerId && a?.modelId === b?.modelId;
}

/** 收回了模型。已经写好的留着；没写完的草稿恢复成原来那份。 */
function stopEverything(db: InboxDb): void {
  const issue = JSON.stringify({ code: "model-not-selected" } satisfies InboxIssue);
  db.exec(`DELETE FROM jobs;
    UPDATE items SET triage = 'skipped', triage_issue = NULL, summary = NULL, summary_search = ''
      WHERE triage <> 'done';
    DELETE FROM drafts WHERE status <> 'ready' AND text = '';
    UPDATE drafts SET status = 'ready', issue = NULL WHERE status <> 'ready'`);
  db.prepare("UPDATE digests SET status = 'failed', issue = ? WHERE status = 'writing'").run(issue);
}

/** 等着重试的、推到明天的，现在就做。有人在做的不动。 */
function runNow(db: InboxDb, now: number): void {
  db.exec(`UPDATE items SET triage = 'waiting', triage_issue = NULL
    WHERE triage <> 'waiting' AND id IN (SELECT target_id FROM jobs WHERE kind = 'triage')`);
  db.prepare("UPDATE jobs SET run_at = ?, attempts = 0 WHERE claimed_by IS NULL").run(now);
}

/** 新的先整理。 */
function fillIn(db: InboxDb, now: number): void {
  const rows = db
    .prepare(
      `SELECT id FROM items WHERE status IN ('open', 'snoozed') AND triage <> 'done'
        AND last_message_at > ? ORDER BY last_message_at DESC`,
    )
    .all(now - BACKFILL_MS) as Array<{ id: string }>;
  const itemChanged = (_db: InboxDb, targetId: string) =>
    enqueue(db, { kind: "triage", targetId }, now);
  for (const { id } of rows) requestTriage(db, id, { itemChanged }, now);
}

function dropDailyDigests(db: InboxDb): void {
  db.exec(`DELETE FROM digests WHERE kind = 'daily' AND status <> 'ready'
    AND id IN (SELECT target_id FROM jobs WHERE kind = 'digest')`);
  dropOrphanJobs(db);
}
