import {
  type ConnectorAccountEdit,
  ConnectorError,
  connectorErrorCode,
  type ConnectorSourceEdit,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemote } from "#src/library/remote.js";
import type { AccountLogins } from "./accountLogins.js";
import type { AccountSessions } from "./accountSessions.js";
import {
  type AccountRow,
  endAccount,
  markCredentialDeleted,
  pauseAccount,
  requestSync,
  requireAccount,
  requireSignedIn,
  setMonthlyBudget,
  setPlatformSearch,
} from "./accountStore.js";
import type { IConnectorsService } from "./contract.js";
import type { CredentialVault } from "./credentialVault.js";
import type { ConnectorsDatabase, ConnectorsDb } from "./database.js";
import type { ConnectorDriver } from "./driver.js";
import { failureFields, toConnectorError } from "./failure.js";
import {
  accountEditSchema,
  accountSchema,
  addSourcesSchema,
  browseSchema,
  isWebUrl,
  loginInputSchema,
  loginSchema,
  parseInput,
  removalSchema,
  sourceEditSchema,
  submissionSchema,
} from "./inputSchemas.js";
import { readAccounts } from "./overview.js";
import type { SyncCoordinator } from "./syncCoordinator.js";
import type { ConnectorsTimings } from "./timings.js";
import type { UsageMeter } from "./usageMeter.js";

const BROWSE_TIMEOUT_MS = 60_000;

interface ConnectorsServiceDependencies {
  drivers: ReadonlyMap<string, ConnectorDriver>;
  database: ConnectorsDatabase;
  library: LibraryRemote;
  vault: CredentialVault;
  sessions: AccountSessions;
  logins: AccountLogins;
  coordinator: SyncCoordinator;
  usage: UsageMeter;
  timings: ConnectorsTimings;
  logger: ServiceLogger;
  onChanged(): void;
}

export function createConnectorsService(deps: ConnectorsServiceDependencies): IConnectorsService {
  const { drivers, database, library, sessions, logins, coordinator, logger } = deps;

  async function run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw toConnectorError(error, operation, logger);
    }
  }

  /** 库还不存在就是没有这个账号。 */
  async function account(id: string, find: typeof requireAccount): Promise<AccountRow> {
    const row = await database.read((db) => find(db, id), null);
    if (!row) throw new ConnectorError("not-found");
    return row;
  }

  /** 改账号，然后让负责同步的进程尽快看到。 */
  async function change(edit: (db: ConnectorsDb) => void): Promise<void> {
    await database.write(edit, undefined);
    coordinator.wake();
    deps.onChanged();
  }

  const refOf = (row: AccountRow) => ({ connector: row.connector_id, accountId: row.id });

  async function requireSource(sourceId: string): Promise<void> {
    const scopes = await library.listScopes();
    if (!scopes.some((scope) => scope.id === sourceId)) throw new ConnectorError("not-found");
  }

  async function editSource(edit: ConnectorSourceEdit): Promise<void> {
    await requireSource(edit.sourceId);
    if (edit.kind === "read-policy") await library.setReadPolicy(edit.sourceId, edit.readPolicy);
    else if (edit.kind === "read-all")
      await library.requestReading({ scopeId: edit.sourceId }, "user");
    else await library.removeScopes({ scopeId: edit.sourceId }, edit.documents);
    deps.onChanged();
  }

  /**
   * 先改状态，所有进程都会停下；再删本机凭证；最后才去平台撤销。
   * 凭据文件坏了时账号照样退出，凭证之后由 SyncCoordinator 补删，这里如实报错。
   */
  async function signOut(row: AccountRow): Promise<void> {
    await database.write((db) => endAccount(db, row.id, "signed-out", Date.now()), undefined);
    deps.onChanged();
    await coordinator.stopAccount(row.id);
    await sessions.close(row.id);
    if (row.credential_stored === 1) {
      const secrets = await deps.vault.take(row.id);
      await database.write((db) => markCredentialDeleted(db, row.id), undefined);
      if (secrets && row.state === "signed-in")
        await sessions.revoke(row, secrets, deps.timings.revokeMs);
    }
    coordinator.wake();
    logger.info(undefined, "connector signed out", {
      connector: row.connector_id,
      account: row.id,
    });
  }

  async function editAccount(edit: ConnectorAccountEdit): Promise<void> {
    const row = await account(edit.accountId, requireAccount);
    switch (edit.kind) {
      case "pause":
        await change((db) => pauseAccount(db, row.id, edit.paused, Date.now()));
        if (!edit.paused) return;
        await coordinator.stopAccount(row.id);
        return sessions.close(row.id);
      case "platform-search":
        return change((db) => setPlatformSearch(db, row.id, edit.enabled));
      case "monthly-budget": {
        const minutes = drivers.get(row.connector_id)?.descriptor.syncIntervalMinutes ?? 0;
        const latest = Date.now() + minutes * deps.timings.minuteMs;
        return change((db) => setMonthlyBudget(db, row.id, edit.calls, latest));
      }
      case "restore-documents":
        await library.restoreExcluded(refOf(row), edit.remoteIds);
        return change((db) => requestSync(db, row.id, "all", Date.now()));
      case "sign-out":
        return signOut(row);
      case "remove": {
        // 凭证暂时删不掉也要继续移除，否则凭据文件坏了时账号永远去不掉。
        const failure = await signOut(row).then(
          () => null,
          (error: unknown) => {
            if (connectorErrorCode(error) === "credential-unavailable") return error;
            throw error;
          },
        );
        await library.removeScopes(refOf(row), edit.documents);
        await change((db) => endAccount(db, row.id, "removed", Date.now()));
        if (failure) throw failure;
      }
    }
  }

  return {
    getOverview: () =>
      run("get-overview", async () => ({
        connectors: [...drivers.values()].map((driver) => driver.descriptor),
        accounts: await readAccounts(
          { ...deps, leaseStaleMs: deps.timings.leaseStaleMs },
          coordinator.holder,
        ),
        logins: logins.list(),
      })),

    beginLogin: (input) =>
      run("begin-login", () => logins.begin(parseInput(loginInputSchema, input))),
    submitLogin: (input) =>
      run("submit-login", async () => logins.submit(parseInput(submissionSchema, input))),
    dismissLogin: (input) =>
      run("dismiss-login", async () => logins.dismiss(parseInput(loginSchema, input).loginId)),

    browseSources: (input) =>
      run("browse-sources", async () => {
        const query = parseInput(browseSchema, input);
        const row = await account(query.accountId, requireSignedIn);
        const signal = AbortSignal.timeout(BROWSE_TIMEOUT_MS);
        const page = await sessions
          .documents(row.id, async (documents) =>
            query.kind === "list"
              ? documents.listSources(query.cursor, signal)
              : { items: [await documents.resolveLink(query.url, signal)], nextCursor: null },
          )
          .catch((error: unknown) => {
            throw signal.aborted ? new ConnectorError("offline") : error;
          });
        const scopes = await library.listScopes(refOf(row));
        const added = new Set(scopes.map((scope) => scope.remoteId));
        return {
          nextCursor: page.nextCursor,
          items: page.items.map((item) => ({
            ...item,
            url: item.url && isWebUrl(item.url) ? item.url : null,
            added: added.has(item.remoteId),
          })),
        };
      }),

    addSources: (input) =>
      run("add-sources", async () => {
        const { accountId, sources, readPolicy } = parseInput(addSourcesSchema, input);
        const row = await account(accountId, requireSignedIn);
        try {
          for (const source of sources)
            await library.addScope({ ...refOf(row), ...source, readPolicy });
        } finally {
          // 中途出错时，前面已经加上的也要开始同步。
          await change((db) => requestSync(db, row.id, "new", Date.now())).catch((error: unknown) =>
            logger.warn(undefined, "connector sync not requested", failureFields(error)),
          );
        }
      }),

    editSource: (input) =>
      run("edit-source", () => editSource(parseInput(sourceEditSchema, input))),
    editAccount: (input) =>
      run("edit-account", () => editAccount(parseInput(accountEditSchema, input))),

    previewRemoval: (input) =>
      run("preview-removal", async () => {
        const target = parseInput(removalSchema, input);
        const { removable, userEdited, inOtherScopes } = await library.previewRemoval(
          "sourceId" in target
            ? { scopeId: target.sourceId }
            : refOf(await account(target.accountId, requireAccount)),
        );
        return { removable, userEdited, inOtherSources: inOtherScopes };
      }),

    listExcluded: (input) =>
      run("list-excluded", async () => {
        const { accountId } = parseInput(accountSchema, input);
        return library.listExcluded(refOf(await account(accountId, requireAccount)));
      }),

    syncNow: (input) =>
      run("sync-now", async () => {
        const { accountId } = parseInput(accountSchema, input);
        const row = await account(accountId, requireSignedIn);
        if (row.paused === 1) throw new ConnectorError("conflict");
        await change((db) => requestSync(db, row.id, "all", Date.now()));
      }),
  };
}
