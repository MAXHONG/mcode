import type { LibraryDb } from "./database.js";
import { deleteDocuments, UNTOUCHED } from "./documentStore.js";
import type { LibraryRemote, RemoteAccountRef, RemoteRemovalTarget } from "./remote.js";
import { requireScope, scopesOf } from "./remoteScopes.js";
import {
  hasMembership,
  markInReach,
  refuseRemoteDocument,
  RESTORE_REACH,
  withdrawReading,
} from "./remoteStore.js";

/** 文档不再属于某个来源的几种情况：停止同步、移走、删除、没有权限，以及用户在资料库里移除。 */

type RemoteDocumentReport = Parameters<LibraryRemote["reportDocuments"]>[0][number];

/** 这些来源里的文档，以及它是否还在别的来源里、用户有没有动过。 */
const AFFECTED = `SELECT d.id, ${UNTOUCHED} AS untouched,
    EXISTS (SELECT 1 FROM remote_memberships o WHERE o.document_id = d.id
      AND o.scope_id NOT IN (SELECT value FROM json_each(:scopes))) AS elsewhere
  FROM documents d WHERE d.id IN (SELECT document_id FROM remote_memberships
    WHERE scope_id IN (SELECT value FROM json_each(:scopes)))`;

export function previewRemoval(db: LibraryDb, target: RemoteRemovalTarget) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(NOT elsewhere AND untouched), 0) AS removable,
        COALESCE(SUM(NOT elsewhere AND NOT untouched), 0) AS userEdited,
        COALESCE(SUM(elsewhere), 0) AS inOtherScopes FROM (${AFFECTED})`,
    )
    .get({ scopes: scopeIds(db, target) });
  return row as { removable: number; userEdited: number; inOtherScopes: number };
}

/** 停止同步。返回不再更新的文档，正在整理它们的要停下。 */
export function removeScopes(
  db: LibraryDb,
  target: RemoteRemovalTarget,
  documents: "remove" | "keep",
  now: number,
): { removedIds: string[]; keptIds: string[] } {
  const scopes = scopeIds(db, target);
  const leaving = db
    .prepare(`SELECT id, untouched FROM (${AFFECTED}) WHERE NOT elsewhere`)
    .all({ scopes }) as Array<{ id: string; untouched: number }>;
  const removed = (row: { untouched: number }) => documents === "remove" && row.untouched === 1;
  const removedIds = leaving.filter(removed).map((row) => row.id);
  const keptIds = leaving.filter((row) => !removed(row)).map((row) => row.id);
  deleteDocuments(db, removedIds);
  db.prepare("DELETE FROM remote_scopes WHERE id IN (SELECT value FROM json_each(?))").run(scopes);
  withdrawReading(db, keptIds, now);
  // 已经没有权限读的，停止同步后也不能再拿来回答。
  db.prepare(
    `UPDATE documents SET ${RESTORE_REACH} WHERE id IN (SELECT value FROM json_each(:ids))
      AND source_state <> 'no-access'`,
  ).run({ ids: JSON.stringify(keptIds), now });
  if (!("scopeId" in target)) forgetAccount(db, target);
  return { removedIds, keptIds };
}

function scopeIds(db: LibraryDb, target: RemoteRemovalTarget): string {
  const scopes = "scopeId" in target ? [requireScope(db, target.scopeId)] : scopesOf(db, target);
  return JSON.stringify(scopes.map((scope) => scope.id));
}

function forgetAccount(db: LibraryDb, account: RemoteAccountRef): void {
  for (const table of ["remote_accounts", "remote_exclusions"])
    db.prepare(`DELETE FROM ${table} WHERE connector = ? AND account_id = ?`).run(
      account.connector,
      account.accountId,
    );
}

/** 记下逐篇核实的结果，返回不再更新的文档。 */
export function applyReports(
  db: LibraryDb,
  reports: readonly RemoteDocumentReport[],
  now: number,
): string[] {
  const find = db.prepare(
    `SELECT r.document_id AS id, r.denied_at, d.source_state FROM remote_documents r
    JOIN documents d ON d.id = r.document_id
    WHERE r.connector = ? AND r.account_id = ? AND r.remote_id = ?`,
  );
  const stopped: string[] = [];
  for (const report of reports) {
    const found = find.get(report.connector, report.accountId, report.remoteId) as
      | { id: string; denied_at: number | null; source_state: string }
      | undefined;
    if (!found) continue;
    if (report.state === "present") {
      const refused = found.source_state === "no-access" && found.denied_at !== null;
      if (leaveStaleScopes(db, found.id, now)) stopped.push(found.id);
      if (!refused) markInReach(db, found.id, now);
      continue;
    }
    const issue =
      report.state === "removed" ? "source-removed" : (report.issue ?? "source-forbidden");
    refuseRemoteDocument(db, found.id, issue, null, now);
    stopped.push(found.id);
  }
  return stopped;
}

/** 只退出最近一次完整列出时没见到它的来源；之后又开始的一次已经见到的不算。返回是否一个都不在了。 */
function leaveStaleScopes(db: LibraryDb, documentId: string, now: number): boolean {
  db.prepare("UPDATE remote_documents SET seen_at = ? WHERE document_id = ?").run(now, documentId);
  const left = db
    .prepare(
      `DELETE FROM remote_memberships WHERE document_id = :id AND generation <
        (SELECT s.complete_generation FROM remote_scopes s WHERE s.id = scope_id)`,
    )
    .run({ id: documentId });
  if (left.changes === 0) return false;
  const detached = !hasMembership(db, documentId);
  if (detached) withdrawReading(db, [documentId], now);
  return detached;
}

/** 用户移除的在线文档要留下记录，否则下一次同步又会登记回来。 */
export function excludeDocuments(db: LibraryDb, ids: readonly string[], now: number): void {
  db.prepare(
    `INSERT OR REPLACE INTO remote_exclusions (connector, account_id, remote_id, title, created_at)
    SELECT r.connector, r.account_id, r.remote_id, d.title, :now
    FROM remote_documents r JOIN documents d ON d.id = r.document_id
    WHERE d.id IN (SELECT value FROM json_each(:ids))`,
  ).run({ ids: JSON.stringify(ids), now });
}

export function listExcluded(
  db: LibraryDb,
  account: RemoteAccountRef,
): Array<{ remoteId: string; title: string }> {
  return db
    .prepare(
      `SELECT remote_id AS remoteId, title FROM remote_exclusions
      WHERE connector = ? AND account_id = ? ORDER BY created_at DESC, remote_id`,
    )
    .all(account.connector, account.accountId) as Array<{ remoteId: string; title: string }>;
}

export function restoreExcluded(
  db: LibraryDb,
  account: RemoteAccountRef,
  remoteIds: readonly string[],
): void {
  db.prepare(
    `DELETE FROM remote_exclusions WHERE connector = ? AND account_id = ?
      AND remote_id IN (SELECT value FROM json_each(?))`,
  ).run(account.connector, account.accountId, JSON.stringify(remoteIds));
}
