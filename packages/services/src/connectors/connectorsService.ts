import {
  type ConnectorAccountEdit,
  ConnectorError,
  connectorErrorCode,
  type ConnectorSourceEdit,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemote, RemoteScope } from "#src/library/remote.js";
import type { AccountDirectories } from "./accountDirectories.js";
import type { AccountLogins } from "./accountLogins.js";
import type { AccountSessions } from "./accountSessions.js";
import {
  type AccountRow,
  endAccount,
  pauseAccount,
  readIssue,
  requestSync,
  requireAccount,
  requireSignedIn,
  setMonthlyBudget,
  setPlatformSearch,
  setSourcesPending,
} from "./accountStore.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { IConnectorsService } from "./contract.js";
import { withCoreNotices } from "./coreNotices.js";
import type { CredentialVault } from "./credentialVault.js";
import type { ConnectorsDatabase, ConnectorsDb } from "./database.js";
import { failureFields, toConnectorError } from "./failure.js";
import { isChosen } from "./grants.js";
import {
  accountEditSchema,
  accountSchema,
  addSourcesSchema,
  browseSchema,
  loginInputSchema,
  loginSchema,
  parseInput,
  removalSchema,
  sourceEditSchema,
  submissionSchema,
} from "./inputSchemas.js";
import { readAccounts } from "./overview.js";
import { rateLimitedUntil } from "./schedule.js";
import { signOutAccount } from "./signOut.js";
import { toCandidate } from "./sourceOffers.js";
import type { SyncCoordinator } from "./syncCoordinator.js";
import type { ConnectorsTimings } from "./timings.js";
import type { UsageMeter } from "./usageMeter.js";

const BROWSE_TIMEOUT_MS = 60_000;

interface ConnectorsServiceDependencies {
  registry: ConnectorRegistry;
  database: ConnectorsDatabase;
  library: LibraryRemote;
  vault: CredentialVault;
  directories: AccountDirectories;
  sessions: AccountSessions;
  logins: AccountLogins;
  coordinator: SyncCoordinator;
  usage: UsageMeter;
  timings: ConnectorsTimings;
  logger: ServiceLogger;
  onChanged(): void;
}

export function createConnectorsService(deps: ConnectorsServiceDependencies): IConnectorsService {
  const { registry, database, library, sessions, logins, coordinator, logger } = deps;
  const { drivers, descriptors } = registry;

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

  async function requireSource(sourceId: string): Promise<RemoteScope> {
    const scope = (await library.listScopes()).find(({ id }) => id === sourceId);
    if (!scope) throw new ConnectorError("not-found");
    return scope;
  }

  async function editSource(edit: ConnectorSourceEdit): Promise<void> {
    const { accountId } = await requireSource(edit.sourceId);
    // 先记下用户自己动过来源，以后接着授权时不再替他选。
    if (edit.kind !== "read-all")
      await database.write((db) => setSourcesPending(db, accountId, false), undefined);
    if (edit.kind === "read-policy") await library.setReadPolicy(edit.sourceId, edit.readPolicy);
    else if (edit.kind === "read-all")
      await library.requestReading({ scopeId: edit.sourceId }, "user");
    else await library.removeScopes({ scopeId: edit.sourceId }, edit.documents);
    deps.onChanged();
  }

  async function editAccount(edit: ConnectorAccountEdit): Promise<void> {
    const row = await account(edit.accountId, requireAccount);
    switch (edit.kind) {
      case "pause":
        await change((db) => pauseAccount(db, row.id, edit.paused, Date.now()));
        if (!edit.paused) return;
        await coordinator.stopAccount(row.id);
        return sessions.closeUnlessEditing(row.id);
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
        return signOutAccount(deps, row);
      case "remove": {
        // 凭证暂时删不掉也要继续移除，否则凭据文件坏了时账号永远去不掉。
        const failure = await signOutAccount(deps, row).then(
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
      run("get-overview", async () => {
        const accounts = await readAccounts(
          { ...deps, leaseStaleMs: deps.timings.leaseStaleMs },
          coordinator.holder,
        );
        const unavailable = [...descriptors.keys()].filter((id) => !drivers.has(id));
        const former = registry.former();
        return {
          connectors: [...descriptors.values()].map(withCoreNotices),
          ...(unavailable.length > 0 ? { unavailable } : {}),
          ...(former.length > 0 ? { former } : {}),
          accounts,
          logins: logins.list(),
        };
      }),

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
        const scopes = await library.listScopes();
        return {
          nextCursor: page.nextCursor,
          items: page.items.map((offer) => toCandidate(offer, scopes, refOf(row))),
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
          await change((db) => {
            setSourcesPending(db, row.id, false);
            requestSync(db, row.id, "new", Date.now());
          }).catch((error: unknown) =>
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
        const descriptor = drivers.get(row.connector_id)?.descriptor;
        if (!descriptor) throw new ConnectorError("connector-disabled");
        if (!isChosen(descriptor, row, "documents")) throw new ConnectorError("permission-missing");
        // 到时间会自己同步；不说原因的话，点了就像没反应。
        const waitUntil = rateLimitedUntil(readIssue(row), Date.now());
        if (waitUntil !== null) throw new ConnectorError("rate-limited", { retryAt: waitUntil });
        await change((db) => requestSync(db, row.id, "all", Date.now()));
      }),
  };
}
