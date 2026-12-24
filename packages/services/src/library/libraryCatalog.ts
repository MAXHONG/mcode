import { setTimeout as delay } from "node:timers/promises";
import {
  LibraryError,
  type LibraryDocument,
  type LibraryDocumentStatus,
  type LibraryFacet,
  type LibrarySourceState,
  type LibraryUnauthorized,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryCatalog, LibraryCoverageDetail } from "./catalog.js";
import type { LibraryDatabase, LibraryDb } from "./database.js";
import { toDocument } from "./documentRows.js";
import {
  countRefusedDocuments,
  countUnknownDocuments,
  listDocuments,
  searchPoints,
} from "./documentSearch.js";
import { getRow } from "./documentStore.js";
import {
  catalogListSchema,
  originalSearchSchema,
  parseInput,
  pointQuerySchema,
} from "./inputSchemas.js";
import { toLibraryError } from "./libraryFailure.js";
import type { OriginalReader } from "./originalReader.js";
import { scanOriginals } from "./originalScan.js";
import { containsQuote, sectionText } from "./originalText.js";
import type { RemoteOriginals } from "./remoteOriginals.js";
import { normalizeTerms } from "./searchText.js";
import { listRules } from "./settingsStore.js";
import type { SourceMonitor } from "./sourceMonitor.js";
import { runTableQuery } from "./tableQuery.js";

const CHECK_BUDGET_MS = 10_000;
/** 核对出处有总时限，一份打不开的在线文档不能占去大半。 */
const VERIFY_OPEN_LIMIT_MS = 12_000;

export function createLibraryCatalog(deps: {
  database: LibraryDatabase;
  monitor: SourceMonitor;
  originals: OriginalReader;
  remote: RemoteOriginals;
  /** 只登记了标题的在线文档排队整理，已经在排的提前；其他文档不受影响。 */
  requestReading(documentIds: readonly string[]): Promise<unknown>;
  logger: ServiceLogger;
}): LibraryCatalog {
  const { database, monitor, originals, remote, logger } = deps;

  /** 调用方取消时抛它自己的 reason；其余失败统一成 LibraryError。 */
  async function run<T>(
    operation: string,
    signal: AbortSignal | undefined,
    task: () => Promise<T>,
  ): Promise<T> {
    try {
      signal?.throwIfAborted();
      return await task();
    } catch (error) {
      signal?.throwIfAborted();
      throw toLibraryError(error, operation, logger);
    }
  }

  return {
    listDocuments: (input) =>
      run("list-documents", undefined, () => {
        const query = parseInput(catalogListSchema, input);
        return database.read((db) => ({
          ...listDocuments(db, query),
          unknown: countUnknownDocuments(db, query),
          ...countRefusedDocuments(db, query),
        }));
      }),

    getDocument: (id) =>
      run("get-document", undefined, () =>
        database.read((db): LibraryDocument | null => {
          const row = getRow(db, id);
          return row && toDocument(row);
        }),
      ),

    searchPoints: (input) =>
      run("search-points", undefined, () => {
        const query = parseInput(pointQuerySchema, input);
        return database.read((db) => searchPoints(db, query));
      }),

    searchOriginals: ({ signal, ...input }) =>
      run("search-originals", signal, async () => {
        const query = parseInput(originalSearchSchema, input);
        if (normalizeTerms(query.terms).length === 0) throw new LibraryError("invalid-request");
        return scanOriginals({ database, originals, remote, logger }, query, signal);
      }),

    readSection: (input, signal) =>
      run("read-section", signal, async () => {
        const { document, parsed } = await originals.open(input.documentId, {
          signal,
          purpose: "answer",
        });
        return {
          document,
          ...sectionText(parsed, input.anchor ?? null, input.maxChars),
          incomplete: parsed.warnings.length > 0,
        };
      }),

    queryTable: ({ documentId, ...query }, signal) =>
      run("query-table", signal, async () => {
        const { document, parsed } = await originals.open(documentId, {
          signal,
          purpose: "answer",
        });
        return {
          document,
          ...runTableQuery(parsed, query),
          incomplete: parsed.warnings.length > 0,
        };
      }),

    verifyQuote: (input, signal) =>
      run("verify-quote", signal, async () => {
        try {
          const { parsed } = await originals.open(input.documentId, {
            signal,
            purpose: "answer",
            timeoutMs: VERIFY_OPEN_LIMIT_MS,
          });
          return containsQuote(parsed, input.anchor, input.quote);
        } catch (error) {
          signal?.throwIfAborted();
          // 打不开就是核对不了，由答案标为“未能核对原文”。
          toLibraryError(error, "verify-quote", logger);
          return false;
        }
      }),

    listRules: () => run("list-rules", undefined, () => database.read(listRules)),

    listFacets: (limit) =>
      run("list-facets", undefined, () =>
        database.read((db) => ({
          departments: countValues(db, "department", limit),
          docTypes: countValues(db, "doc_type", limit),
        })),
      ),

    checkCoverage: () =>
      run("check-coverage", undefined, async () => {
        // 网络盘断开时检查会一直没有结果；按上次知道的状态回答，不让提问一直等着。
        await Promise.race([monitor.checkAll(), delay(CHECK_BUDGET_MS, undefined, { ref: false })]);
        const offline = await remote.unavailable();
        const { rows, refused } = await database.read((db) => ({
          rows: documentStates(db),
          refused: refusedDocuments(db),
        }));
        const coverage: LibraryCoverageDetail = {
          documents: rows.length,
          notReadyIds: [],
          missingIds: [],
          changedIds: [],
          listed: 0,
          ...refused,
          offlineConnectors: offline.connectors,
          offlineDocuments: offline.documents,
        };
        // 每份文档只计一次：找不到原文最严重，其次是读不到、原文有更新、没整理完整。
        for (const row of rows) {
          if (row.source_state === "missing") coverage.missingIds.push(row.id);
          else if (row.source_state === "no-access") continue;
          else if (row.source_state === "changed") coverage.changedIds.push(row.id);
          else if (row.status === "listed") coverage.listed += 1;
          else if (row.status !== "ready") coverage.notReadyIds.push(row.id);
        }
        return coverage;
      }),

    recheckOnline: (since) =>
      run("recheck-online", undefined, async () => {
        const { connectors } = await remote.unavailable(since);
        return { ...(await database.read(refusedDocuments)), offlineConnectors: connectors };
      }),

    requestReading: (documentIds) =>
      run("request-reading", undefined, async () => {
        await deps.requestReading(documentIds);
      }),
  };
}

interface DocumentState {
  id: string;
  status: LibraryDocumentStatus;
  source_state: LibrarySourceState;
}

/** 在线文档可能有几千份，只取判断要用的几列。 */
function documentStates(db: LibraryDb): DocumentState[] {
  return db
    .prepare("SELECT id, status, source_state FROM documents")
    .all() as unknown as DocumentState[];
}

function refusedDocuments(db: LibraryDb): Pick<LibraryCoverageDetail, "noAccess" | "unauthorized"> {
  const { count } = db
    .prepare("SELECT COUNT(*) AS count FROM documents WHERE source_state = 'no-access'")
    .get() as { count: number };
  const unauthorized = db
    .prepare(
      `SELECT r.connector, r.account_id AS accountId, d.issue_detail AS "grant",
        COUNT(*) AS documents
      FROM documents d JOIN remote_documents r ON r.document_id = d.id
      WHERE d.source_state = 'no-access' AND d.issue_code = 'source-not-authorized'
      GROUP BY r.connector, r.account_id, d.issue_detail ORDER BY documents DESC, "grant"`,
    )
    .all() as unknown as LibraryUnauthorized[];
  return { noAccess: count, unauthorized };
}

function countValues(
  db: LibraryDb,
  column: "department" | "doc_type",
  limit: number,
): LibraryFacet[] {
  return db
    .prepare(
      `SELECT ${column} AS value, COUNT(*) AS count FROM documents WHERE ${column} IS NOT NULL
      GROUP BY ${column} ORDER BY count DESC, value LIMIT ?`,
    )
    .all(limit) as unknown as LibraryFacet[];
}
