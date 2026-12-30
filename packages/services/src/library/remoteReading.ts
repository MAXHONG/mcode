import type { LibraryIssue, LibraryIssueCode } from "@mcode/shared";
import { LIBRARY_TRANSIENT_ISSUES } from "./catalog.js";
import type { LibraryDb } from "./database.js";
import type { DocumentRow } from "./documentRows.js";
import { getRow } from "./documentStore.js";
import {
  completeReading,
  failReading,
  holdsClaim,
  type ReadingClaim,
  type ReadingResult,
} from "./readingClaims.js";
import type { RemoteAccountRef } from "./remote.js";
import {
  isRemoteRefusal,
  markInReach,
  readRemoteDocument,
  refuseRemoteDocument,
  type RemoteDocumentRow,
  remoteContentHash,
  updateRemoteVersion,
  withdrawReading,
} from "./remoteStore.js";

/** 整理在线文档时的认领、提交和失败处理。与本机文件的区别：按读到的版本提交，来源不可用不算失败。 */

interface OpenedRemote {
  version: string;
  modifiedAt: number;
  /** 正文的 sha256。 */
  digest: string;
}

/** 来源不可用时，隔这么久自己再试一次；账号恢复时会立即继续。 */
const BLOCK_MS: Partial<Record<LibraryIssueCode, number>> = {
  "source-offline": 60_000,
  "source-rate-limited": 60_000,
  // 多半是连接器反复出错，先停了一会儿；到时间它又能用，但没有人来通知。
  "source-disabled": 5 * 60_000,
};
const LONG_BLOCK_MS = 60 * 60_000;

/**
 * 记下打开时读到的版本。打开期间同步可能已经登记了更新的版本，不能用旧的盖掉它。
 * 认领已经失效时返回 null；unchanged 表示正文和上次整理时一样，不用再发给模型。
 */
export function noteReadVersion(
  db: LibraryDb,
  claim: ReadingClaim,
  before: RemoteDocumentRow,
  opened: OpenedRemote,
  now: number,
): { row: DocumentRow; firstRead: boolean; unchanged: boolean } | null {
  const remote = readRemoteDocument(db, claim.documentId);
  if (!remote || !holdsClaim(db, claim)) return null;
  if (remote.version === before.version)
    updateRemoteVersion(db, getRow(db, claim.documentId)!, remote, opened, now);
  const row = getRow(db, claim.documentId)!;
  // 上次因为模型出错没读全的，正文没变也值得再读一遍。
  const incomplete =
    remote.read_issue_code !== null && LIBRARY_TRANSIENT_ISSUES.has(remote.read_issue_code);
  return {
    row,
    firstRead: row.read_hash !== remoteContentHash(remote, opened.version),
    unchanged: row.read_hash !== null && remote.read_digest === opened.digest && !incomplete,
  };
}

/** 提交结果。整理期间平台上又有更新时，结果照样有用，只是标为原文已更新，稍后再整理。 */
export function completeRemoteReading(
  db: LibraryDb,
  claim: ReadingClaim,
  result: ReadingResult,
  opened: OpenedRemote,
  now: number,
): { points: number } | null {
  const remote = readRemoteDocument(db, claim.documentId);
  const readHash = remote && remoteContentHash(remote, opened.version);
  const committed = completeReading(db, claim, result, now, readHash);
  if (!committed) return null;
  db.prepare(
    `UPDATE remote_documents SET read_digest = :digest, read_issue_code = :code,
      read_issue_detail = :detail, denied_at = NULL WHERE document_id = :id`,
  ).run({
    id: claim.documentId,
    digest: opened.digest,
    code: result.issue?.code ?? null,
    detail: result.issue?.detail ?? null,
  });
  markInReach(db, claim.documentId, now);
  return committed;
}

/** 版本变了而正文没变（例如只改了评论）：沿用上次的结果，不发给模型。认领失效时返回 null。 */
export function completeUnchanged(
  db: LibraryDb,
  claim: ReadingClaim,
  opened: OpenedRemote,
  now: number,
): { points: number } | null {
  const remote = readRemoteDocument(db, claim.documentId);
  if (!remote || !holdsClaim(db, claim)) return null;
  db.prepare("UPDATE documents SET read_hash = ? WHERE id = ?").run(
    remoteContentHash(remote, opened.version),
    claim.documentId,
  );
  db.prepare("UPDATE remote_documents SET denied_at = NULL WHERE document_id = ?").run(
    claim.documentId,
  );
  withdrawReading(db, [claim.documentId], now);
  markInReach(db, claim.documentId, now);
  return { points: getRow(db, claim.documentId)!.point_count };
}

/** 没有权限、已删除、类型不支持都不重试；自动整理的试完次数后改天再来，不逐篇标成失败。 */
export function failRemoteReading(
  db: LibraryDb,
  claim: ReadingClaim,
  failure: { issue: LibraryIssue; transient: boolean },
  now: number,
): void {
  if (!holdsClaim(db, claim)) return;
  const { code, detail } = failure.issue;
  if (isRemoteRefusal(code)) {
    refuseRemoteDocument(db, claim.documentId, code, now, now, detail);
    return;
  }
  failReading(db, claim, failure, now);
  const automatic = readRemoteDocument(db, claim.documentId)?.queued_for === "auto";
  if (automatic && failure.transient && getRow(db, claim.documentId)?.status === "failed")
    withdrawReading(db, [claim.documentId], now);
}

/** 账号暂时不可用：它的文档留在队列里，到时间或账号恢复后继续，不影响本机文件。 */
export function blockAccount(
  db: LibraryDb,
  account: RemoteAccountRef,
  code: LibraryIssueCode,
  until: number,
): void {
  db.prepare(
    `INSERT INTO remote_accounts (connector, account_id, issue_code, blocked_until)
    VALUES (:connector, :accountId, :code, :until)
    ON CONFLICT (connector, account_id)
      DO UPDATE SET issue_code = excluded.issue_code, blocked_until = excluded.blocked_until`,
  ).run({ connector: account.connector, accountId: account.accountId, code, until });
}

/** 返回之前是不是不可用。 */
export function unblockAccount(db: LibraryDb, account: RemoteAccountRef): boolean {
  const removed = db
    .prepare("DELETE FROM remote_accounts WHERE connector = ? AND account_id = ?")
    .run(account.connector, account.accountId);
  return removed.changes === 1;
}

export function retryBlockedAt(code: LibraryIssueCode, now: number): number {
  return now + (BLOCK_MS[code] ?? LONG_BLOCK_MS);
}

/** 整理时才发现来源不可用。连接器可能同时报告了更准确的恢复时间，以它的为准。 */
export function blockAccountOf(
  db: LibraryDb,
  documentId: string,
  code: LibraryIssueCode,
  now: number,
): void {
  const remote = readRemoteDocument(db, documentId);
  if (!remote) return;
  const account = { connector: remote.connector, accountId: remote.account_id };
  const blocked = db
    .prepare(
      `SELECT 1 FROM remote_accounts WHERE connector = ? AND account_id = ? AND blocked_until > ?`,
    )
    .get(account.connector, account.accountId, now);
  if (!blocked) blockAccount(db, account, code, retryBlockedAt(code, now));
}
