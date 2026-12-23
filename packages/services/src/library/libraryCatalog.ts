import { setTimeout as delay } from "node:timers/promises";
import { LibraryError, type LibraryDocument } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type {
  LibraryCatalog,
  LibraryCoverageDetail,
  LibraryOriginalSearchResult,
} from "./catalog.js";
import type { LibraryDatabase } from "./database.js";
import { toDocument } from "./documentRows.js";
import {
  countUnknownDocuments,
  listDocuments,
  rankForOriginals,
  searchPoints,
} from "./documentSearch.js";
import { getRow, listRows } from "./documentStore.js";
import {
  catalogListSchema,
  originalSearchSchema,
  parseInput,
  pointQuerySchema,
} from "./inputSchemas.js";
import { toLibraryError } from "./libraryFailure.js";
import type { OriginalReader } from "./originalReader.js";
import { searchParsed } from "./originalSearch.js";
import { containsQuote, sectionText } from "./originalText.js";
import { normalizeTerms } from "./searchText.js";
import { listRules } from "./settingsStore.js";
import type { SourceMonitor } from "./sourceMonitor.js";
import { runTableQuery } from "./tableQuery.js";

const MAX_SCANNED_ORIGINALS = 25;
const SCAN_BUDGET_MS = 20_000;
const CHECK_BUDGET_MS = 10_000;
/** 一份文档最多占用几分之一的命中名额，避免第一份就用完；只查一两份时相应放宽。 */
const SHARING_DOCUMENTS = 4;

export function createLibraryCatalog(deps: {
  database: LibraryDatabase;
  monitor: SourceMonitor;
  originals: OriginalReader;
  logger: ServiceLogger;
}): LibraryCatalog {
  const { database, monitor, originals, logger } = deps;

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
        const terms = normalizeTerms(query.terms);
        if (terms.length === 0) throw new LibraryError("invalid-request");
        const ids = await database.read((db) => rankForOriginals(db, query, terms));
        const budget = AbortSignal.timeout(SCAN_BUDGET_MS);
        const stop = signal ? AbortSignal.any([signal, budget]) : budget;
        const perDocument = Math.ceil(query.limit / Math.min(SHARING_DOCUMENTS, ids.length || 1));
        const hits: LibraryOriginalSearchResult["hits"] = [];
        const scanned: LibraryOriginalSearchResult["scanned"] = [];
        const unreadableIds: string[] = [];
        for (const documentId of ids.slice(0, MAX_SCANNED_ORIGINALS)) {
          const room = query.limit - hits.length;
          if (room === 0 || budget.aborted) break;
          try {
            const { parsed } = await originals.open(documentId, stop);
            const found = searchParsed(parsed, terms, Math.min(room, perDocument));
            hits.push(...found.hits.map((hit) => ({ documentId, ...hit })));
            const incomplete = parsed.warnings.length > 0;
            scanned.push({ documentId, total: found.total, incomplete });
          } catch (error) {
            signal?.throwIfAborted();
            // 时间用完时没查完的这一份计入 remaining，不算打不开。
            if (budget.aborted) break;
            toLibraryError(error, "search-originals", logger);
            unreadableIds.push(documentId);
          }
        }
        return {
          hits,
          scanned,
          unreadableIds,
          remaining: ids.length - scanned.length - unreadableIds.length,
        };
      }),

    readSection: (input, signal) =>
      run("read-section", signal, async () => {
        const { document, parsed } = await originals.open(input.documentId, signal);
        return {
          document,
          ...sectionText(parsed, input.anchor ?? null, input.maxChars),
          incomplete: parsed.warnings.length > 0,
        };
      }),

    queryTable: ({ documentId, ...query }, signal) =>
      run("query-table", signal, async () => {
        const { document, parsed } = await originals.open(documentId, signal);
        return { document, ...runTableQuery(parsed, query) };
      }),

    verifyQuote: (input, signal) =>
      run("verify-quote", signal, async () => {
        try {
          const { parsed } = await originals.open(input.documentId, signal);
          return containsQuote(parsed, input.anchor, input.quote);
        } catch (error) {
          signal?.throwIfAborted();
          // 打不开就是核对不了，由答案标为“未能核对原文”。
          toLibraryError(error, "verify-quote", logger);
          return false;
        }
      }),

    listRules: () => run("list-rules", undefined, () => database.read(listRules)),

    checkCoverage: () =>
      run("check-coverage", undefined, async () => {
        // 网络盘断开时检查会一直没有结果；按上次知道的状态回答，不让提问一直等着。
        await Promise.race([monitor.checkAll(), delay(CHECK_BUDGET_MS, undefined, { ref: false })]);
        const rows = await database.read(listRows);
        const coverage: LibraryCoverageDetail = {
          documents: rows.length,
          notReadyIds: [],
          missingIds: [],
          changedIds: [],
        };
        // 每份文档只计一次：找不到原文最严重，其次是原文有更新、没整理完整。
        for (const row of rows) {
          if (row.source_state === "missing") coverage.missingIds.push(row.id);
          else if (row.source_state === "changed") coverage.changedIds.push(row.id);
          else if (row.status !== "ready") coverage.notReadyIds.push(row.id);
        }
        return coverage;
      }),
  };
}
