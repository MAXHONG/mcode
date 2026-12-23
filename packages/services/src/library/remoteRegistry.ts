import { randomUUID } from "node:crypto";
import type { LibraryDb } from "./database.js";
import { type DocumentRow, editedFieldsOf, writeCard } from "./documentRows.js";
import { getRows, touchDocument } from "./documentStore.js";
import type { RemoteItem, RemoteSyncSummary } from "./remote.js";
import type { ScopeRow } from "./remoteScopes.js";
import {
  markInReach,
  refuseRemoteDocument,
  remoteContentHash,
  type RemoteDocumentRow,
  remoteTitle,
  updateRemoteVersion,
} from "./remoteStore.js";
import { normalizeForSearch } from "./searchText.js";

interface KnownDocument {
  row: DocumentRow;
  remote: RemoteDocumentRow;
  /** 上次列到时在这个来源里的位置；还不在这个来源里时为 null。 */
  path: string | null;
}

/** 登记列目录得到的一批文档：标题、位置和版本。只登记，不排队整理。 */
export function registerRemoteItems(
  db: LibraryDb,
  scope: ScopeRow,
  batch: readonly RemoteItem[],
  now: number,
): RemoteSyncSummary {
  const summary: RemoteSyncSummary = { added: 0, updated: 0, unchanged: 0, excluded: 0 };
  // 同一篇可能在一批里出现两次，以后面的为准。
  const items = new Map(batch.map((item) => [item.remoteId, item]));
  const remoteIds = JSON.stringify([...items.keys()]);
  const excluded = excludedIds(db, scope, remoteIds);
  const known = knownDocuments(db, scope, remoteIds);
  const seen: string[] = [];
  const join = db.prepare(
    `INSERT INTO remote_memberships (scope_id, document_id, path, search_path, generation)
    VALUES (:scopeId, :documentId, :path, :searchPath, :generation)
    ON CONFLICT (scope_id, document_id) DO UPDATE SET path = excluded.path,
      search_path = excluded.search_path, generation = excluded.generation`,
  );
  for (const item of items.values()) {
    if (excluded.has(item.remoteId)) {
      summary.excluded += 1;
      continue;
    }
    const existing = known.get(item.remoteId);
    const documentId = existing?.row.id ?? insertDocument(db, scope, item, now);
    const moved = existing?.path !== item.path;
    if (moved)
      join.run({
        scopeId: scope.id,
        documentId,
        path: item.path,
        searchPath: normalizeForSearch(item.path),
        generation: scope.generation,
      });
    seen.push(documentId);
    if (!existing) summary.added += 1;
    else if (updateDocument(db, existing, item, moved, now)) summary.updated += 1;
    else summary.unchanged += 1;
  }
  const ids = JSON.stringify(seen);
  db.prepare(
    `UPDATE remote_memberships SET generation = :generation WHERE scope_id = :scopeId
      AND document_id IN (SELECT value FROM json_each(:ids))`,
  ).run({ scopeId: scope.id, generation: scope.generation, ids });
  db.prepare(
    `UPDATE remote_documents SET seen_at = :now
    WHERE document_id IN (SELECT value FROM json_each(:ids))`,
  ).run({ now, ids });
  return summary;
}

function excludedIds(db: LibraryDb, scope: ScopeRow, remoteIds: string): ReadonlySet<string> {
  const rows = db
    .prepare(
      `SELECT remote_id FROM remote_exclusions WHERE connector = ? AND account_id = ?
        AND remote_id IN (SELECT value FROM json_each(?))`,
    )
    .all(scope.connector, scope.account_id, remoteIds) as Array<{ remote_id: string }>;
  return new Set(rows.map((row) => row.remote_id));
}

function knownDocuments(
  db: LibraryDb,
  scope: ScopeRow,
  remoteIds: string,
): ReadonlyMap<string, KnownDocument> {
  const found = db
    .prepare(
      `SELECT r.*, m.path FROM remote_documents r
      LEFT JOIN remote_memberships m ON m.document_id = r.document_id AND m.scope_id = ?
      WHERE r.connector = ? AND r.account_id = ?
        AND r.remote_id IN (SELECT value FROM json_each(?))`,
    )
    .all(scope.id, scope.connector, scope.account_id, remoteIds) as unknown as Array<
    RemoteDocumentRow & { path: string | null }
  >;
  const rows = getRows(
    db,
    found.map((remote) => remote.document_id),
  );
  return new Map(
    found.map((remote) => [
      remote.remote_id,
      { row: rows.get(remote.document_id)!, remote, path: remote.path },
    ]),
  );
}

function insertDocument(db: LibraryDb, scope: ScopeRow, item: RemoteItem, now: number): string {
  const id = randomUUID();
  const identity = {
    connector: scope.connector,
    account_id: scope.account_id,
    remote_id: item.remoteId,
  };
  db.prepare(
    `INSERT INTO documents (id, source_kind, source_key, source_url, source_modified_at, file_name,
      format, size_bytes, content_hash, status, issue_code, queued_at, imported_at, updated_at)
    VALUES (:id, 'connector', :key, :url, :modifiedAt, :title, :format, :sizeBytes, :hash,
      'listed', :issue, :now, :now, :now)`,
  ).run({
    id,
    key: `${scope.connector}:${scope.account_id}:${item.remoteId}`,
    url: item.url,
    modifiedAt: item.modifiedAt,
    title: item.title,
    format: item.format,
    sizeBytes: item.sizeBytes ?? 0,
    hash: remoteContentHash(identity, item.version),
    issue: item.unreadable ? "source-unsupported" : null,
    now,
  });
  db.prepare(
    `INSERT INTO remote_documents (document_id, connector, account_id, remote_id, remote_type,
      version, seen_at)
    VALUES (:id, :connector, :account_id, :remote_id, :remoteType, :version, :now)`,
  ).run({ id, ...identity, remoteType: item.remoteType, version: item.version, now });
  writeCard(db, id, item.title, {
    title: remoteTitle(item.title),
    summary: "",
    docType: null,
    department: null,
    date: null,
    keywords: [],
  });
  return id;
}

/** 返回有没有变化。这里不排队：要不要重新整理由队列按登记的版本判断。 */
function updateDocument(
  db: LibraryDb,
  { row, remote }: KnownDocument,
  item: RemoteItem,
  moved: boolean,
  now: number,
): boolean {
  const described = updateDescription(db, row, remote, item);
  const updated = updateRemoteVersion(db, row, remote, item, now);
  // 打开时被拒绝的，列表里照样有它，不能当作权限恢复了；从列表里消失过又出现的才算。
  const refused = row.source_state === "no-access" && remote.denied_at !== null;
  const outOfReach = ["missing", "detached", "no-access"].includes(row.source_state);
  const recovered =
    !refused && (outOfReach || item.version !== remote.version) && markInReach(db, row.id, now);
  if (item.unreadable) refuseRemoteDocument(db, row.id, "source-unsupported", null, now);
  if (described || moved) touchDocument(db, row.id, now);
  return described || moved || updated || recovered;
}

/** 网址、格式和大小；用户自己填过的网址不覆盖。 */
function updateDescription(
  db: LibraryDb,
  row: DocumentRow,
  remote: RemoteDocumentRow,
  item: RemoteItem,
): boolean {
  if (item.remoteType !== remote.remote_type)
    db.prepare("UPDATE remote_documents SET remote_type = ? WHERE document_id = ?").run(
      item.remoteType,
      row.id,
    );
  const url = editedFieldsOf(row).includes("sourceUrl") ? row.source_url : item.url;
  const sizeBytes = item.sizeBytes ?? 0;
  if (url === row.source_url && item.format === row.format && sizeBytes === row.size_bytes)
    return false;
  db.prepare("UPDATE documents SET source_url = ?, format = ?, size_bytes = ? WHERE id = ?").run(
    url,
    item.format,
    sizeBytes,
    row.id,
  );
  return true;
}
