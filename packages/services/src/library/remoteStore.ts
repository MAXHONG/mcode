import { LIBRARY_LIMITS, type LibraryIssueCode, plainLabel } from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import { type DocumentRow, editedFieldsOf, toDocument, writeCard } from "./documentRows.js";
import { getRow } from "./documentStore.js";
import type { RemoteAccountRef } from "./remote.js";

/**
 * 在线文档的登记信息。documents 里的 content_hash 由版本推出，不是正文哈希；
 * source_state 由“在不在某个来源里、整理过的是不是当前版本”推出，另有拒绝访问和删除两种外来事实。
 */

export interface RemoteDocumentRow {
  document_id: string;
  connector: string;
  account_id: string;
  remote_id: string;
  remote_type: string;
  version: string;
  /** 上次整理时正文的 sha256；用户要求重新整理时清空，不能因为正文没变就跳过。 */
  read_digest: string | null;
  /** 上次整理得不完整的原因；退出队列时据此恢复成“内容不全”。 */
  read_issue_code: LibraryIssueCode | null;
  /** 不是用户点名、排在本机文件后面的原因：auto 自动整理，scope 整个来源一起整理。 */
  queued_for: "auto" | "scope" | null;
  /** 最近一次自动整理的时间，“一篇每天最多一次”按它算。 */
  auto_read_at: number | null;
  /** 打开时被拒绝的时间。列表里仍然看得到它，不能当作权限已经恢复。 */
  denied_at: number | null;
  opened_at: number | null;
  seen_at: number;
}

const REFUSALS = [
  "source-not-authorized",
  "source-forbidden",
  "source-restricted",
  "source-removed",
  "source-unsupported",
] as const satisfies readonly LibraryIssueCode[];

export type RemoteRefusal = (typeof REFUSALS)[number];

export type RemoteOpenOutcome =
  | { kind: "opened"; version: string; modifiedAt: number; title?: string }
  | { kind: "failed"; issue: RemoteRefusal; detail?: string };

const MAX_FILE_NAME_CHARS = 500;

interface RemoteVersionFacts {
  version: string;
  modifiedAt: number;
  title?: string;
}

const READ_ISSUE = (column: "code" | "detail") =>
  `(SELECT r.read_issue_${column} FROM remote_documents r WHERE r.document_id = documents.id)`;

const WITHDRAW = `status = CASE WHEN read_hash IS NULL THEN 'listed'
    WHEN ${READ_ISSUE("code")} IS NULL THEN 'ready' ELSE 'partial' END,
  issue_code = ${READ_ISSUE("code")}, issue_detail = ${READ_ISSUE("detail")},
  attempts = 0, retry_at = NULL, claimed_by = NULL, claimed_at = NULL,
  progress_done = 0, progress_total = 0,
  content_revision = content_revision + 1, revision = revision + 1, updated_at = :now`;

const RESTORED_ISSUE = (column: "code" | "detail") => `CASE WHEN issue_code LIKE 'source-%'
  THEN CASE status WHEN 'partial' THEN ${READ_ISSUE(column)} END ELSE issue_${column} END`;

const STATE_IN_REACH = `CASE
  WHEN NOT EXISTS (SELECT 1 FROM remote_memberships m WHERE m.document_id = documents.id)
    THEN 'detached'
  WHEN read_hash IS NULL OR read_hash = content_hash THEN 'current' ELSE 'changed' END`;

/** 原文确定还在、能读：去掉来源方面的说明，恢复成按登记推出的状态。 */
export const RESTORE_REACH = `source_state = ${STATE_IN_REACH},
  issue_code = ${RESTORED_ISSUE("code")}, issue_detail = ${RESTORED_ISSUE("detail")},
  revision = revision + 1, updated_at = :now`;

/** 这篇文档本身读不了，换个时间再试也一样。 */
export function isRemoteRefusal(code: LibraryIssueCode): code is RemoteRefusal {
  return (REFUSALS as readonly LibraryIssueCode[]).includes(code);
}

/** 带上连接器、账号和文档 id：不同文档的版本号可能恰好相同，也不会和本机文件的哈希相同。 */
export function remoteContentHash(
  remote: Pick<RemoteDocumentRow, "connector" | "account_id" | "remote_id">,
  version: string,
): string {
  return `remote:${remote.connector}:${remote.account_id}:${remote.remote_id}:${version}`;
}

export function readRemoteDocument(db: LibraryDb, documentId: string): RemoteDocumentRow | null {
  const row = db.prepare("SELECT * FROM remote_documents WHERE document_id = ?").get(documentId);
  return (row as RemoteDocumentRow | undefined) ?? null;
}

/** 打开原文后更新登记；changed 表示要广播，requeued 表示已整理过的文档需要重新整理。 */
export function noteRemoteOpened(
  db: LibraryDb,
  documentId: string,
  outcome: RemoteOpenOutcome,
  now: number,
): { changed: boolean; requeued: boolean } {
  const before = getRow(db, documentId);
  const remote = readRemoteDocument(db, documentId);
  if (!before || !remote) return { changed: false, requeued: false };
  if (outcome.kind === "failed")
    refuseRemoteDocument(db, documentId, outcome.issue, now, now, outcome.detail);
  else {
    db.prepare(
      "UPDATE remote_documents SET opened_at = :now, seen_at = :now, denied_at = NULL WHERE document_id = :id",
    ).run({ id: documentId, now });
    // 停止同步的文档内容停在当时，看一眼原文不改变它。
    if (hasMembership(db, documentId))
      updateRemoteVersion(
        db,
        before,
        remote,
        { ...outcome, title: outcome.title ? remoteFileName(outcome.title) : undefined },
        now,
      );
    markInReach(db, documentId, now);
  }
  const after = getRow(db, documentId)!;
  return {
    changed: after.revision !== before.revision,
    requeued:
      after.source_state === "changed" &&
      (before.source_state !== "changed" || before.content_hash !== after.content_hash),
  };
}

/**
 * 读不到原文：退出队列并记下原因。deniedAt 为空表示从列表里消失后核实的，重新出现就算恢复；
 * 有值表示列表里看得到、打开时被拒绝，要等再次打开成功。detail 是缺了哪一项授权。
 */
export function refuseRemoteDocument(
  db: LibraryDb,
  documentId: string,
  issue: RemoteRefusal,
  deniedAt: number | null,
  now: number,
  detail: string | null = null,
): void {
  withdrawReading(db, [documentId], now);
  // 停止同步的文档本来就不再更新，原文删了也不影响它。
  if (issue === "source-removed" && !hasMembership(db, documentId)) return;
  const denied = issue !== "source-removed" && issue !== "source-unsupported";
  if (denied)
    db.prepare("UPDATE remote_documents SET denied_at = ? WHERE document_id = ?").run(
      deniedAt,
      documentId,
    );
  db.prepare(
    `UPDATE documents SET source_state = COALESCE(:state, source_state), issue_code = :issue,
      issue_detail = :detail, revision = revision + 1, updated_at = :now
    WHERE id = :id AND (source_state <> COALESCE(:state, source_state)
      OR issue_code IS NOT :issue OR issue_detail IS NOT :detail)`,
  ).run({
    id: documentId,
    state: denied ? "no-access" : issue === "source-removed" ? "missing" : null,
    issue,
    detail,
    now,
  });
}

/** 返回有没有变化。 */
export function markInReach(db: LibraryDb, documentId: string, now: number): boolean {
  const updated = db
    .prepare(
      `UPDATE documents SET ${RESTORE_REACH}
      WHERE id = :id AND (source_state <> ${STATE_IN_REACH} OR issue_code LIKE 'source-%')`,
    )
    .run({ id: documentId, now });
  return updated.changes === 1;
}

/**
 * 以前打开时被拒绝的不再当作没有权限，下次打开再看；从列表里消失后核实的不算。返回有没有变化。
 * 当天已经试过一次的也能马上再整理：那一次没有读到内容。
 */
export function restoreDenied(db: LibraryDb, account: RemoteAccountRef, now: number): boolean {
  const denied = `SELECT document_id FROM remote_documents
    WHERE connector = :connector AND account_id = :accountId AND denied_at IS NOT NULL`;
  const ref = { connector: account.connector, accountId: account.accountId };
  const restored = db
    .prepare(
      `UPDATE documents SET ${RESTORE_REACH}
      WHERE source_state = 'no-access' AND id IN (${denied})`,
    )
    .run({ ...ref, now });
  db.prepare(
    `UPDATE remote_documents SET denied_at = NULL, auto_read_at = NULL
    WHERE document_id IN (${denied})`,
  ).run(ref);
  return restored.changes > 0;
}

/**
 * 离开队列，回到最近一次整理的结果；从来没有整理过的回到只登记标题，没整理成的也一样。
 * 收回认领，正在整理的一方提交时会发现并丢弃结果。
 */
export function withdrawReading(db: LibraryDb, ids: readonly string[], now: number): void {
  db.prepare(
    `UPDATE documents SET ${WITHDRAW} WHERE id IN (SELECT value FROM json_each(:ids))
      AND status IN ('queued', 'reading', 'failed')`,
  ).run({ ids: JSON.stringify(ids), now });
}

/**
 * 登记新的版本、修改时间和标题，返回有没有变化。正在整理的不打断：读到的是哪个版本，提交时就记哪个版本。
 * 上次没整理成的换了内容，回到可以再整理的状态。
 */
export function updateRemoteVersion(
  db: LibraryDb,
  row: DocumentRow,
  remote: RemoteDocumentRow,
  facts: RemoteVersionFacts,
  now: number,
): boolean {
  const renamed = facts.title !== undefined && facts.title !== row.file_name;
  const updated = facts.version !== remote.version;
  if (renamed) renameRemoteDocument(db, row, facts.title!);
  if (updated)
    db.prepare("UPDATE remote_documents SET version = ? WHERE document_id = ?").run(
      facts.version,
      row.id,
    );
  if (!updated && !renamed && facts.modifiedAt === row.source_modified_at) return false;
  db.prepare(
    `UPDATE documents SET content_hash = :hash, source_modified_at = :modifiedAt,
      revision = revision + 1, updated_at = :now WHERE id = :id`,
  ).run({
    id: row.id,
    hash: remoteContentHash(remote, facts.version),
    modifiedAt: facts.modifiedAt,
    now,
  });
  if (updated && row.status === "failed") withdrawReading(db, [row.id], now);
  return true;
}

/**
 * 4.4.0 不认识在线文档，会把排队中的当成找不到文件标成失败。退回旧版又升级回来后恢复原样；
 * 4.5.0 起在线文档不会出现这个错误码。
 */
export function repairRolledBack(db: LibraryDb): void {
  db.prepare(
    `UPDATE documents SET ${WITHDRAW}
    WHERE source_kind = 'connector' AND status = 'failed' AND issue_code = 'file-not-found'`,
  ).run({ now: Date.now() });
}

/** 标题始终跟随平台，用户自己改过的除外。 */
function renameRemoteDocument(db: LibraryDb, row: DocumentRow, title: string): void {
  db.prepare("UPDATE documents SET file_name = ? WHERE id = ?").run(title, row.id);
  const card = toDocument(row);
  writeCard(db, row.id, title, {
    ...card,
    title: editedFieldsOf(row).includes("title") ? card.title : remoteTitle(title),
  });
}

/** 平台给出的标题原样保留，不去掉像扩展名的结尾；只清理控制字符并限制长度。 */
export function remoteFileName(title: string): string {
  return plainLabel(title, MAX_FILE_NAME_CHARS);
}

export function remoteTitle(fileName: string): string {
  return fileName.slice(0, LIBRARY_LIMITS.maxTitleChars);
}

export function hasMembership(db: LibraryDb, documentId: string): boolean {
  return (
    db.prepare("SELECT 1 FROM remote_memberships WHERE document_id = ? LIMIT 1").get(documentId) !==
    undefined
  );
}
