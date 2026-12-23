import type { LibrarySourceState } from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import type { RemoteAccountRef } from "./remote.js";

/** 一篇在线文档在平台上的位置。 */
export interface RemotePlace extends RemoteAccountRef {
  documentId: string;
  remoteId: string;
  state: LibrarySourceState;
}

/** 这些文档里的在线文档，不保证顺序。 */
export function findRemotePlaces(db: LibraryDb, documentIds: readonly string[]): RemotePlace[] {
  return db
    .prepare(
      `SELECT r.document_id AS documentId, r.connector, r.account_id AS accountId,
        r.remote_id AS remoteId, d.source_state AS state
      FROM remote_documents r JOIN documents d ON d.id = r.document_id
      WHERE r.document_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(documentIds)) as unknown as RemotePlace[];
}

/** 各账号还在同步、有权限读的文档数量。 */
export function countReadableByAccount(
  db: LibraryDb,
): Array<RemoteAccountRef & { documents: number }> {
  return db
    .prepare(
      `SELECT r.connector, r.account_id AS accountId, COUNT(*) AS documents
      FROM remote_documents r JOIN documents d ON d.id = r.document_id
      WHERE d.source_state IN ('current', 'changed')
      GROUP BY r.connector, r.account_id ORDER BY r.connector, r.account_id`,
    )
    .all() as unknown as Array<RemoteAccountRef & { documents: number }>;
}
