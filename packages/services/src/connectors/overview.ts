import type { ConnectorAccount, ConnectorSource } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemote, RemoteScope } from "#src/library/remote.js";
import { type AccountRow, currentIssue, listAccounts, readGrants } from "./accountStore.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { ConnectorsDatabase } from "./database.js";
import { toConnectorError } from "./failure.js";
import { isChosen } from "./grants.js";
import { type LeaseRow, listLeases, liveHolder } from "./leaseStore.js";
import { fromSourceIssue } from "./libraryIssues.js";
import { messagesStateOf } from "./messagingAccounts.js";
import { budgetIssue, isSyncRequested } from "./schedule.js";
import type { UsageMeter } from "./usageMeter.js";

interface OverviewDependencies {
  registry: ConnectorRegistry;
  database: ConnectorsDatabase;
  library: LibraryRemote;
  usage: UsageMeter;
  leaseStaleMs: number;
  logger: ServiceLogger;
}

/** 界面看到的账号。移除过的不显示。 */
export async function readAccounts(
  deps: OverviewDependencies,
  holder: string,
): Promise<ConnectorAccount[]> {
  const { rows, leases } = await deps.database.read(
    (db) => ({
      rows: listAccounts(db).filter((row) => row.state !== "removed"),
      leases: new Map(listLeases(db).map((lease) => [lease.account_id, lease])),
    }),
    { rows: [], leases: new Map<string, LeaseRow>() },
  );
  return Promise.all(
    rows.map(async (row) => {
      await deps.registry.settled(row.connector_id);
      const now = Date.now();
      const descriptor = deps.registry.descriptors.get(row.connector_id);
      const disabled = deps.registry.isDisabled(row.connector_id);
      const live = liveHolder(leases.get(row.id), now, deps.leaseStaleMs);
      // 负责的进程突然退出时，进度会停在“正在同步”，租约失效后就不算了。
      // 由另一个进程负责时，它隔几秒才看到请求；这期间也显示正在同步，不然点了像没反应。
      // 只授权了消息的账号没有人来取走同步请求，不能一直显示正在同步。
      const syncing =
        live !== null &&
        (row.sync_started_at !== null || isSyncRequested(row, now)) &&
        descriptor !== undefined &&
        isChosen(descriptor, row, "documents");
      const { sources, issue } = await readSources(deps, row, { syncing, disabled });
      const signedIn = row.state === "signed-in";
      const used = await deps.usage.usedThisMonth(row.id);
      // 自动整理也会用到上限，不能等下一次同步才发现。
      const overBudget = signedIn ? budgetIssue(row, used, now) : null;
      return {
        id: row.id,
        connectorId: row.connector_id,
        name: row.name,
        organization: row.organization,
        signedIn,
        paused: row.paused === 1,
        handledElsewhere: live !== null && live !== holder,
        issue: disabled
          ? { code: "connector-disabled" }
          : (currentIssue(row, now) ?? issue ?? overBudget),
        grants: readGrants(row),
        platformSearch: row.platform_search === 1,
        monthlyCalls: { used, budget: row.monthly_budget },
        syncing,
        syncedAt: row.synced_at,
        nextSyncAt: signedIn && row.paused === 0 && !disabled ? row.next_sync_at : null,
        connectedAt: row.created_at,
        sources,
        messages: descriptor
          ? messagesStateOf(descriptor, row, { live: live !== null, disabled }, now)
          : null,
      };
    }),
  );
}

/** 一个账号的来源读不出来时，说明出了问题，不能显示成“还没有选知识库”，也不影响其他账号。 */
async function readSources(
  deps: OverviewDependencies,
  row: AccountRow,
  { syncing, disabled }: { syncing: boolean; disabled: boolean },
): Promise<{ sources: ConnectorSource[]; issue: ConnectorAccount["issue"] }> {
  try {
    const scopes = await deps.library.listScopes({
      connector: row.connector_id,
      accountId: row.id,
    });
    const current = syncing ? row.sync_source_id : null;
    const sources = scopes.map((scope) => ({
      ...toSource(scope, scope.id === current),
      issue: fromSourceIssue(scope.issue, disabled),
    }));
    return { sources, issue: null };
  } catch (error) {
    const failure = toConnectorError(error, "list-sources", deps.logger);
    return { sources: [], issue: failure.toIssue() };
  }
}

function toSource(scope: RemoteScope, syncing: boolean): Omit<ConnectorSource, "issue"> {
  return {
    id: scope.id,
    name: scope.name,
    url: scope.url,
    readPolicy: scope.readPolicy,
    counts: { ...scope.counts },
    syncing,
    syncedAt: scope.syncedAt,
  };
}
