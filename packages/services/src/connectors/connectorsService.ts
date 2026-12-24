import {
  type ConnectorAccountEdit,
  type ConnectorDescriptor,
  ConnectorError,
  connectorErrorCode,
  type ConnectorSourceEdit,
  type ConnectorText,
  plainLabel,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemote } from "#src/library/remote.js";
import type { AccountDirectories } from "./accountDirectories.js";
import type { AccountLogins } from "./accountLogins.js";
import type { AccountSessions } from "./accountSessions.js";
import {
  type AccountRow,
  endAccount,
  getAccount,
  hasEnded,
  markCredentialDeleted,
  pauseAccount,
  readIssue,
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
import { isChosen } from "./grants.js";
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
import { rateLimitedUntil, syncIntervalMinutes } from "./schedule.js";
import type { SyncCoordinator } from "./syncCoordinator.js";
import type { ConnectorsTimings } from "./timings.js";
import type { UsageMeter } from "./usageMeter.js";

const BROWSE_TIMEOUT_MS = 60_000;
const MAX_NAME_CHARS = 200;
const MAX_DETAIL_CHARS = 500;

interface ConnectorsServiceDependencies {
  drivers: ReadonlyMap<string, ConnectorDriver>;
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

/** 与产品无关、每个连接器都要在连接前说清楚的事，由核心统一加上。 */
function withCoreNotices(descriptor: ConnectorDescriptor): ConnectorDescriptor {
  const { title, capabilities } = descriptor;
  if (!capabilities.documents) return descriptor;
  const minutes = syncIntervalMinutes(descriptor);
  const hours = minutes / 60;
  const every = Number.isInteger(hours)
    ? { "zh-CN": `${hours} 小时`, "en-US": hours === 1 ? "hour" : `${hours} hours` }
    : { "zh-CN": `${minutes} 分钟`, "en-US": `${minutes} minutes` };
  const notices: ConnectorText[] = [
    ...descriptor.notices,
    {
      "zh-CN": `Mcode 大约每 ${every["zh-CN"]}检查一次有没有新的和改过的文档，连接后也可以随时点“立即同步”。`,
      "en-US": `Mcode checks for new and changed documents about every ${every["en-US"]}. After connecting, you can also select Sync now at any time.`,
    },
  ];
  if (capabilities.documents.search) {
    notices.push({
      "zh-CN": `提问时如果文档太多、不能逐篇打开，Mcode 会把问题里的检索词发给${title["zh-CN"]}自己的搜索，用来决定先看哪几篇。连接后可以在同步设置里关闭。`,
      "en-US": `When there are too many documents to open one by one, Mcode sends the search terms in your question to ${title["en-US"]}'s own search to decide which ones to read first. You can turn this off in the sync settings after connecting.`,
    });
  }
  return { ...descriptor, notices };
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
   * 先改状态，所有进程都会停下；再删本机凭证；然后去平台撤销，最后删官方工具的目录。
   * 凭据文件坏了时账号照样退出，没删成的之后由 SyncCoordinator 补删，这里如实报错。
   */
  async function signOut(row: AccountRow): Promise<void> {
    await database.write((db) => endAccount(db, row.id, "signed-out", Date.now()), undefined);
    deps.onChanged();
    await coordinator.stopAccount(row.id);
    await sessions.close(row.id);
    try {
      if (row.credential_stored === 1) {
        const secrets = await deps.vault.take(row.id);
        await database.write((db) => markCredentialDeleted(db, row.id), undefined);
        if (secrets && row.state === "signed-in")
          await sessions.revoke(row, secrets, deps.timings.revokeMs);
      }
    } finally {
      const latest = await database.read((db) => getAccount(db, row.id), null);
      // 等平台撤销的这几秒里，用户可能又登录了同一个账号。
      if (!latest || hasEnded(latest))
        await deps.directories.discard(deps.directories.account(row.id));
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
        connectors: [...drivers.values()].map((driver) => withCoreNotices(driver.descriptor)),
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
        const scopes = (await library.listScopes()).filter(
          (scope) => scope.connector === row.connector_id,
        );
        return {
          nextCursor: page.nextCursor,
          items: page.items.map(({ personal, ...item }) => {
            const syncing = scopes.filter((scope) => scope.remoteId === item.remoteId);
            const others = personal ? [] : syncing.filter((scope) => scope.accountId !== row.id);
            return {
              ...item,
              name: plainLabel(item.name, MAX_NAME_CHARS),
              detail: item.detail && plainLabel(item.detail, MAX_DETAIL_CHARS),
              url: item.url && isWebUrl(item.url) ? item.url : null,
              added: syncing.some((scope) => scope.accountId === row.id),
              addedByAccountId: others[0]?.accountId ?? null,
            };
          }),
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
        const descriptor = drivers.get(row.connector_id)?.descriptor;
        if (!descriptor || !isChosen(descriptor, row, "documents"))
          throw new ConnectorError("permission-missing");
        // 到时间会自己同步；不说原因的话，点了就像没反应。
        const waitUntil = rateLimitedUntil(readIssue(row), Date.now());
        if (waitUntil !== null) throw new ConnectorError("rate-limited", { retryAt: waitUntil });
        await change((db) => requestSync(db, row.id, "all", Date.now()));
      }),
  };
}
