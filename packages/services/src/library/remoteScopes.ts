import { randomUUID } from "node:crypto";
import { LibraryError, type LibraryIssue, type LibraryIssueCode } from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import type {
  RemoteAccountRef,
  RemoteDocumentRef,
  RemoteScope,
  RemoteScopeInput,
} from "./remote.js";
import { normalizeForSearch } from "./searchText.js";

/** 正在同步的来源：知识库、文件夹或单篇文档。停止同步就删掉这一行。 */

export interface ScopeRow {
  id: string;
  connector: string;
  account_id: string;
  remote_id: string;
  name: string;
  url: string | null;
  read_policy: RemoteScope["readPolicy"];
  /** 每次开始列目录加一；写入时核对，先前那次就此作废。 */
  generation: number;
  /** 最近一次完整列出是第几次；比它旧的登记说明那次没有见到。 */
  complete_generation: number;
  synced_at: number | null;
  issue_code: LibraryIssueCode | null;
  issue_detail: string | null;
}

export function requireScope(db: LibraryDb, scopeId: string): ScopeRow {
  const row = db.prepare("SELECT * FROM remote_scopes WHERE id = ?").get(scopeId);
  if (!row) throw new LibraryError("not-found");
  return row as unknown as ScopeRow;
}

export function scopesOf(db: LibraryDb, account: RemoteAccountRef): ScopeRow[] {
  return db
    .prepare("SELECT * FROM remote_scopes WHERE connector = ? AND account_id = ?")
    .all(account.connector, account.accountId) as unknown as ScopeRow[];
}

/** 各项数量互不重叠；没整理成的和原文已删除的只算在 total 里。 */
export function listScopes(db: LibraryDb, account?: RemoteAccountRef): RemoteScope[] {
  const count = (statuses: string, condition = "1") =>
    `COALESCE(SUM(d.source_state NOT IN ('no-access', 'missing') AND d.status IN (${statuses})
      AND ${condition}), 0)`;
  const rows = db
    .prepare(
      `SELECT s.*, COUNT(d.id) AS total, ${count("'ready', 'partial'")} AS ready,
        ${count("'queued', 'reading'")} AS waiting,
        ${count("'listed'", "d.issue_code IS NULL")} AS listed,
        ${count("'listed'", "d.issue_code IS NOT NULL")} AS unreadable,
        COALESCE(SUM(d.source_state = 'no-access'), 0) AS no_access
      FROM remote_scopes s
      LEFT JOIN remote_memberships m ON m.scope_id = s.id
      LEFT JOIN documents d ON d.id = m.document_id
      ${account ? "WHERE s.connector = :connector AND s.account_id = :accountId" : ""}
      GROUP BY s.id ORDER BY s.created_at, s.rowid`,
    )
    .all(account ? { connector: account.connector, accountId: account.accountId } : {});
  return (
    rows as unknown as Array<
      ScopeRow &
        Record<"total" | "ready" | "waiting" | "listed" | "unreadable" | "no_access", number>
    >
  ).map((row) => ({
    id: row.id,
    connector: row.connector,
    accountId: row.account_id,
    remoteId: row.remote_id,
    name: row.name,
    url: row.url,
    readPolicy: row.read_policy,
    counts: {
      total: row.total,
      ready: row.ready,
      waiting: row.waiting,
      listed: row.listed,
      unreadable: row.unreadable,
      noAccess: row.no_access,
    },
    syncedAt: row.synced_at,
    issue: row.issue_code
      ? { code: row.issue_code, ...(row.issue_detail ? { detail: row.issue_detail } : {}) }
      : null,
  }));
}

export function saveScope(db: LibraryDb, input: RemoteScopeInput, now: number): string {
  const saved = db
    .prepare(
      `INSERT INTO remote_scopes (id, connector, account_id, remote_id, name, search_name, url,
        read_policy, created_at)
      VALUES (:id, :connector, :accountId, :remoteId, :name, :searchName, :url, :readPolicy, :now)
      ON CONFLICT (connector, account_id, remote_id)
        DO UPDATE SET name = excluded.name, search_name = excluded.search_name, url = excluded.url
      RETURNING id`,
    )
    .get({
      id: randomUUID(),
      connector: input.connector,
      accountId: input.accountId,
      remoteId: input.remoteId,
      name: input.name,
      searchName: normalizeForSearch(input.name),
      url: input.url,
      readPolicy: input.readPolicy,
      now,
    }) as { id: string };
  return saved.id;
}

export function startListing(db: LibraryDb, scopeId: string): number {
  requireScope(db, scopeId);
  const { generation } = db
    .prepare(
      "UPDATE remote_scopes SET generation = generation + 1 WHERE id = ? RETURNING generation",
    )
    .get(scopeId) as { generation: number };
  return generation;
}

/** 别处又开始了一次，或者这个来源已经停止同步时抛错，这一次的结果不能再写入。 */
export function requireListing(db: LibraryDb, scopeId: string, generation: number): ScopeRow {
  const scope = requireScope(db, scopeId);
  if (scope.generation !== generation) throw new LibraryError("conflict");
  return scope;
}

export function finishListing(
  db: LibraryDb,
  scope: ScopeRow,
  result: { complete: boolean; issue: LibraryIssue | null },
  now: number,
): void {
  // 只能搜索的来源每次都不完整但不算出错，同样更新时间；中途失败时保留上一次的时间。
  db.prepare(
    `UPDATE remote_scopes SET issue_code = :code, issue_detail = :detail,
      synced_at = CASE WHEN :done THEN :now ELSE synced_at END,
      complete_generation = CASE WHEN :complete THEN generation ELSE complete_generation END
    WHERE id = :id`,
  ).run({
    id: scope.id,
    code: result.issue?.code ?? null,
    detail: result.issue?.detail ?? null,
    done: result.complete || !result.issue ? 1 : 0,
    complete: result.complete ? 1 : 0,
    now,
  });
}

/**
 * 最近一次完整列出时没见到、还不知道原因的文档。已经核实为删除或没有权限的不再逐篇去问：
 * 恢复以后会重新出现在列表里。
 */
export function unseenDocuments(db: LibraryDb, scopeId: string): RemoteDocumentRef[] {
  return db
    .prepare(
      `SELECT r.connector, r.account_id AS accountId, r.remote_id AS remoteId,
        r.remote_type AS remoteType
      FROM remote_memberships m
      JOIN remote_scopes s ON s.id = m.scope_id
      JOIN remote_documents r ON r.document_id = m.document_id
      JOIN documents d ON d.id = m.document_id
      WHERE m.scope_id = ? AND m.generation < s.complete_generation
        AND d.source_state <> 'missing'
        AND NOT (d.source_state = 'no-access' AND r.denied_at IS NULL)
      ORDER BY m.document_id`,
    )
    .all(scopeId) as unknown as RemoteDocumentRef[];
}
