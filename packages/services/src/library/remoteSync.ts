import type { LibraryIssueCode } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import {
  requestCitedReading,
  requestDocumentReading,
  requestScopeReading,
  withdrawBackground,
} from "./automaticReading.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import type { LibraryDatabase, LibraryDb } from "./database.js";
import { idsSchema, parseInput } from "./inputSchemas.js";
import { toLibraryError } from "./libraryFailure.js";
import type { ReaderQueue } from "./readerQueue.js";
import type { LibraryRemote, RemoteAccountRef, RemoteAccountState } from "./remote.js";
import type { RemoteOriginals } from "./remoteOriginals.js";
import { blockAccount, retryBlockedAt, unblockAccount } from "./remoteReading.js";
import { registerRemoteItems } from "./remoteRegistry.js";
import {
  applyReports,
  listExcluded,
  previewRemoval,
  removeScopes,
  restoreExcluded,
} from "./remoteRemoval.js";
import {
  accountSchema,
  identifiersSchema,
  parseItems,
  readPolicySchema,
  reportsSchema,
  scopeInputSchema,
} from "./remoteSchemas.js";
import {
  finishListing,
  listScopes,
  requireListing,
  requireScope,
  saveScope,
  startListing,
  unseenDocuments,
} from "./remoteScopes.js";
import { restoreDenied } from "./remoteStore.js";

const ISSUE_OF_STATE: Record<Exclude<RemoteAccountState, "ready">, LibraryIssueCode> = {
  "signed-out": "source-signed-out",
  disabled: "source-disabled",
  offline: "source-offline",
  limited: "source-rate-limited",
};

export function createLibraryRemote(deps: {
  database: LibraryDatabase;
  originals: RemoteOriginals;
  queue: ReaderQueue;
  notifier: ChangeNotifier;
  logger: ServiceLogger;
}): LibraryRemote {
  const { database, originals, queue, notifier, logger } = deps;

  async function run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw toLibraryError(error, operation, logger);
    }
  }

  const write = <T>(task: (db: LibraryDb, now: number) => T): Promise<T> =>
    database.write((db) => task(db, Date.now()));

  return {
    bindReader(connector, reader) {
      const unbind = originals.bind(connector, reader);
      queue.attach(connector);
      let bound = true;
      return () => {
        if (!bound) return;
        bound = false;
        queue.detach(connector);
        unbind();
      };
    },

    listScopes: (account) =>
      run("list-scopes", () => {
        const wanted = account && parseInput(accountSchema, account);
        return database.read((db) => listScopes(db, wanted));
      }),

    addScope: (input) =>
      run("add-scope", async () => {
        const scope = parseInput(scopeInputSchema, input);
        const scopeId = await write((db, now) => saveScope(db, scope, now));
        notifier.changed();
        return { scopeId };
      }),

    setReadPolicy: (scopeId, readPolicy) =>
      run("set-read-policy", async () => {
        const policy = parseInput(readPolicySchema, readPolicy);
        const withdrawn = await write((db, now) => {
          requireScope(db, scopeId);
          db.prepare("UPDATE remote_scopes SET read_policy = ? WHERE id = ?").run(policy, scopeId);
          return policy === "listed" ? withdrawBackground(db, scopeId, now) : [];
        });
        queue.cancel(withdrawn);
        notifier.changed();
        queue.wake();
      }),

    requestReading: (target, reason) =>
      run("request-reading", async () => {
        const queued = await write((db, now) => {
          if ("scopeId" in target) {
            requireScope(db, target.scopeId);
            return requestScopeReading(db, target.scopeId, now);
          }
          const ids = parseInput(idsSchema, target.documentIds);
          return reason === "answer"
            ? requestCitedReading(db, ids, now)
            : requestDocumentReading(db, ids, now);
        });
        if (queued > 0) notifier.changed();
        if (reason === "user") queue.resume();
        else queue.wake();
        return { queued };
      }),

    beginSync: (scopeId) =>
      run("begin-sync", async () => ({
        generation: await write((db) => startListing(db, scopeId)),
      })),

    syncDocuments: ({ scopeId, generation, items }) =>
      run("sync-documents", async () => {
        const batch = parseItems(items);
        const summary = await write((db, now) =>
          registerRemoteItems(db, requireListing(db, scopeId, generation), batch.items, now),
        );
        if (batch.invalid > 0)
          logger.warn(undefined, "remote documents skipped", { scopeId, count: batch.invalid });
        // 几千篇要分几十批登记，合并通知，界面不必每批都重新读取。
        if (summary.added + summary.updated > 0) notifier.progress();
        return { ...summary, invalid: batch.invalid };
      }),

    finishSync: ({ scopeId, generation, complete, issue }) =>
      run("finish-sync", async () => {
        const unseen = await write((db, now) => {
          const scope = requireListing(db, scopeId, generation);
          finishListing(db, scope, { complete, issue: issue ?? null }, now);
          return complete ? unseenDocuments(db, scopeId) : [];
        });
        notifier.changed();
        queue.wake();
        return { unseen };
      }),

    reportDocuments: (items) =>
      run("report-documents", async () => {
        const reports = parseInput(reportsSchema, items);
        const stopped = await write((db, now) => applyReports(db, reports, now));
        queue.cancel(stopped);
        notifier.changed();
        queue.wake();
      }),

    setAccountState: (account, state, retryAt) =>
      run("set-account-state", async () => {
        const { connector, accountId } = parseInput(accountSchema, account);
        const ref: RemoteAccountRef = { connector, accountId };
        originals.setAccountState(ref, state, retryAt);
        if (state === "signed-out") originals.forget(ref);
        const changed = await write((db, now) => {
          if (state === "ready") return unblockAccount(db, ref);
          const code = ISSUE_OF_STATE[state];
          blockAccount(db, ref, code, retryAt ?? retryBlockedAt(code, now));
          return true;
        });
        if (changed) notifier.changed();
        queue.wake();
      }),

    retryDenied: (account) =>
      run("retry-denied", async () => {
        const ref = parseInput(accountSchema, account);
        const changed = await write((db, now) => restoreDenied(db, ref, now));
        if (!changed) return;
        notifier.changed();
        queue.wake();
      }),

    previewRemoval: (target) =>
      run("preview-removal", () => database.read((db) => previewRemoval(db, target))),

    removeScopes: (target, documents) =>
      run("remove-scopes", async () => {
        const { account, removedIds, keptIds } = await write((db, now) => {
          const scope = "scopeId" in target ? requireScope(db, target.scopeId) : null;
          return {
            account: scope
              ? { connector: scope.connector, accountId: scope.account_id }
              : (target as RemoteAccountRef),
            ...removeScopes(db, target, documents, now),
          };
        });
        queue.cancel([...removedIds, ...keptIds]);
        originals.forget(account);
        notifier.changed();
        queue.wake();
        return { removed: removedIds.length, kept: keptIds.length };
      }),

    listExcluded: (account) =>
      run("list-excluded", () => {
        const wanted = parseInput(accountSchema, account);
        return database.read((db) => listExcluded(db, wanted));
      }),

    restoreExcluded: (account, remoteIds) =>
      run("restore-excluded", async () => {
        const wanted = parseInput(accountSchema, account);
        const ids = parseInput(identifiersSchema, remoteIds);
        await write((db) => restoreExcluded(db, wanted, ids));
      }),
  };
}
