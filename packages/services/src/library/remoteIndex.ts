import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemoteIndex } from "./catalog.js";
import type { LibraryDatabase } from "./database.js";
import { toDocument } from "./documentRows.js";
import { getRow, getRows } from "./documentStore.js";
import { toLibraryError } from "./libraryFailure.js";

/** 停止同步的不算：它的账号可能已经移除，内容也停在当时。 */
const IN_SCOPE = "EXISTS (SELECT 1 FROM remote_memberships m WHERE m.document_id = r.document_id)";

export function createLibraryRemoteIndex(
  database: LibraryDatabase,
  logger: ServiceLogger,
): LibraryRemoteIndex {
  async function run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw toLibraryError(error, operation, logger);
    }
  }

  return {
    locate: (documentIds) =>
      run("locate-remote", () =>
        database.read((db) => {
          const rows = db
            .prepare(
              `SELECT r.document_id AS id, r.connector, r.account_id AS accountId,
                r.remote_id AS remoteId, r.remote_type AS remoteType
              FROM remote_documents r
              WHERE r.document_id IN (SELECT value FROM json_each(?)) AND ${IN_SCOPE}`,
            )
            .all(JSON.stringify(documentIds)) as Array<Record<string, string>>;
          return new Map(
            rows.map(({ id, connector, accountId, remoteId, remoteType }) => [
              id!,
              {
                connector: connector!,
                accountId: accountId!,
                remoteId: remoteId!,
                remoteType: remoteType!,
              },
            ]),
          );
        }),
      ),

    find: ({ connector, remoteId }) =>
      run("find-remote", () =>
        database.read((db) => {
          const found = db
            .prepare(
              `SELECT r.document_id AS id, r.account_id AS accountId FROM remote_documents r
              WHERE r.connector = ? AND r.remote_id = ? AND ${IN_SCOPE} ORDER BY r.rowid`,
            )
            .all(connector, remoteId) as Array<{ id: string; accountId: string }>;
          const rows = getRows(
            db,
            found.map(({ id }) => id),
          );
          return found.flatMap(({ id, accountId }) => {
            const row = rows.get(id);
            return row ? [{ accountId, document: toDocument(row) }] : [];
          });
        }),
      ),

    findByUrl: (url) =>
      run("find-remote-url", () =>
        database.read((db) => {
          const found = db
            .prepare(
              `SELECT d.id FROM documents d JOIN remote_documents r ON r.document_id = d.id
              WHERE d.source_url = ? LIMIT 1`,
            )
            .get(url) as { id: string } | undefined;
          const row = found && getRow(db, found.id);
          return row ? toDocument(row) : null;
        }),
      ),
  };
}
