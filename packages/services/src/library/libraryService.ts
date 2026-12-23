import { LibraryError, type LibraryDocumentDetail, type LibraryOverview } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryModelGateway } from "./catalog.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import type { ILibraryService } from "./contract.js";
import type { LibraryDatabase, LibraryDb } from "./database.js";
import { forgetReading, withdrawAutomatic } from "./automaticReading.js";
import { toDocument } from "./documentRows.js";
import { listDocuments } from "./documentSearch.js";
import {
  deleteDocuments,
  getRow,
  getRows,
  holdDocuments,
  requeueDocuments,
  touchDocument,
  updateCard,
} from "./documentStore.js";
import { importLocalFiles } from "./importer.js";
import {
  documentPatchSchema,
  idSchema,
  idsSchema,
  importPathsSchema,
  listSchema,
  originalInputSchema,
  parseInput,
  pointEditSchema,
  ruleEditSchema,
  settingsSchema,
  uploadSchema,
} from "./inputSchemas.js";
import { toLibraryError } from "./libraryFailure.js";
import type { OriginalReader } from "./originalReader.js";
import { originalView } from "./originalText.js";
import { readOverview } from "./overview.js";
import { addPoint, getPoint, listPoints, removePoint, updatePoint } from "./pointStore.js";
import type { ReaderQueue } from "./readerQueue.js";
import { excludeDocuments } from "./remoteRemoval.js";
import { addRule, readSettings, removeRule, updateRule, writeSettings } from "./settingsStore.js";
import type { SourceMonitor } from "./sourceMonitor.js";
import type { LibraryUploads } from "./uploads.js";

interface LibraryServiceDependencies {
  database: LibraryDatabase;
  dataDir(): string;
  gateway: LibraryModelGateway;
  monitor: SourceMonitor;
  notifier: ChangeNotifier;
  originals: OriginalReader;
  queue: ReaderQueue;
  uploads: LibraryUploads;
  logger: ServiceLogger;
}

export function createLibraryService(deps: LibraryServiceDependencies): ILibraryService {
  const { database, dataDir, gateway, monitor, notifier, originals, queue, uploads, logger } = deps;

  async function run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw toLibraryError(error, operation, logger);
    }
  }

  const overview = (): Promise<LibraryOverview> =>
    database.read((db) =>
      readOverview(db, {
        pauseReason: queue.pauseReason,
        storageDir: dataDir(),
        now: Date.now(),
      }),
    );

  return {
    getOverview: () =>
      run("get-overview", async () => {
        const result = await overview();
        queue.wake();
        monitor.checkInBackground();
        void uploads.cleanLeftovers();
        return result;
      }),

    listDocuments: (input) =>
      run("list-documents", () => {
        const query = parseInput(listSchema, input);
        return database.read((db) => listDocuments(db, query));
      }),

    getDocument: (id) =>
      run("get-document", () => {
        const documentId = parseInput(idSchema, id);
        return database.read((db) => (getRow(db, documentId) ? detail(db, documentId) : null));
      }),

    importFiles: (paths) =>
      run("import-files", async () => {
        const wanted = parseInput(importPathsSchema, paths);
        try {
          return await importLocalFiles(database, wanted);
        } finally {
          // 中途出错时，前面已经登记的文件也要显示并整理。
          notifier.changed();
          queue.wake();
          void monitor.checkAll().catch(() => undefined);
        }
      }),

    uploadChunk: (request, bytes) =>
      run("upload-chunk", async () => {
        if (!(bytes instanceof Uint8Array)) throw new LibraryError("invalid-request");
        const result = await uploads.receive(parseInput(uploadSchema, request), bytes);
        if (result.completed) {
          notifier.changed();
          queue.wake();
        }
        return result;
      }),

    updateDocument: (patch) =>
      run("update-document", async () => {
        const { id, ...changes } = parseInput(documentPatchSchema, patch);
        const result = await database.write((db) => {
          const row = getRow(db, id);
          if (!row) throw new LibraryError("not-found");
          updateCard(db, row, changes, Date.now());
          return detail(db, id);
        });
        notifier.changed();
        return result;
      }),

    removeDocuments: (ids) =>
      run("remove-documents", async () => {
        const wanted = parseInput(idsSchema, ids);
        const rows = await database.write((db) => {
          holdDocuments(db, wanted, Date.now());
          return [...getRows(db, wanted).values()];
        });
        queue.cancel(wanted);
        // 先删存放副本：删不掉的文档留在库里，用户能看到并重试。
        const kept = new Set<string>();
        for (const row of rows)
          if (row.source_kind === "upload")
            await uploads.removeStored(row.id).catch(() => kept.add(row.id));
        const removed = rows.map((row) => row.id).filter((id) => !kept.has(id));
        await database.write((db) => {
          excludeDocuments(db, removed, Date.now());
          deleteDocuments(db, removed);
        });
        notifier.changed();
        if (kept.size > 0) throw new LibraryError("busy", String(kept.size));
      }),

    rereadDocuments: (ids) =>
      run("reread-documents", async () => {
        const wanted = parseInput(idsSchema, ids);
        const requeued = await database.write((db) => {
          forgetReading(db, wanted);
          return requeueDocuments(db, wanted, Date.now());
        });
        if (wanted.length > 0 && requeued.length === 0) throw new LibraryError("not-found");
        queue.cancel(requeued);
        notifier.changed();
        queue.resume();
      }),

    editPoint: (edit) =>
      run("edit-point", async () => {
        const change = parseInput(pointEditSchema, edit);
        const { documentId } = change;
        const result = await database.write((db) => {
          if (!getRow(db, documentId)) throw new LibraryError("not-found");
          const row = change.pointId === null ? null : getPoint(db, documentId, change.pointId);
          if (change.pointId !== null && !row) throw new LibraryError("not-found");
          if (change.kind === "remove") removePoint(db, row!);
          else if (row) updatePoint(db, row, change);
          else addPoint(db, documentId, change);
          touchDocument(db, documentId, Date.now());
          return detail(db, documentId);
        });
        notifier.changed();
        return result;
      }),

    editRule: (edit) =>
      run("edit-rule", async () => {
        const change = parseInput(ruleEditSchema, edit);
        await database.write((db) => {
          if (change.kind === "remove") removeRule(db, change.ruleId);
          else if (change.ruleId === null) addRule(db, change.text, Date.now());
          else updateRule(db, change.ruleId, change.text, Date.now());
        });
        notifier.changed();
        return overview();
      }),

    updateSettings: (settings) =>
      run("update-settings", async () => {
        const next = parseInput(settingsSchema, settings);
        const previous = await database.write((db) => {
          const current = readSettings(db);
          writeSettings(db, next);
          if (!next.readerModel) withdrawAutomatic(db, Date.now());
          return current;
        });
        // 收回授权或换了模型后，已经在路上的请求也要停；没整理完的一篇由新模型重新整理。
        if (JSON.stringify(previous.readerModel) !== JSON.stringify(next.readerModel))
          queue.cancelCurrent();
        gateway.revoke(next);
        queue.resume();
        notifier.changed();
        return overview();
      }),

    readOriginal: (input) =>
      run("read-original", async () => {
        const { documentId, anchor } = parseInput(originalInputSchema, input);
        const { parsed } = await originals.open(documentId);
        return { documentId, ...originalView(parsed, anchor ?? null) };
      }),
  };
}

function detail(db: LibraryDb, id: string): LibraryDocumentDetail {
  const row = getRow(db, id);
  if (!row) throw new LibraryError("not-found");
  return { document: toDocument(row), points: listPoints(db, id) };
}
