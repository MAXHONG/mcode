import { ConnectorError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { RemoteDocumentReader } from "#src/library/remote.js";
import type { AccountSessions } from "./accountSessions.js";
import { listAccounts } from "./accountStore.js";
import type { ConnectorsDatabase } from "./database.js";
import { toConnectorError } from "./failure.js";
import { toLibraryError } from "./libraryIssues.js";
import { budgetIssue } from "./schedule.js";
import type { UsageMeter } from "./usageMeter.js";

interface RemoteReaderDependencies {
  database: ConnectorsDatabase;
  sessions: AccountSessions;
  usage: UsageMeter;
  logger: ServiceLogger;
}

/**
 * 资料库要读在线文档时回头调用这里。用户停用的只是后台同步，打开原文、回答问题和整理
 * 仍然可用；退出登录后一律报 source-signed-out。
 */
export function createRemoteReader(
  connectorId: string,
  { database, sessions, usage, logger }: RemoteReaderDependencies,
): RemoteDocumentReader {
  async function run<T>(
    operation: string,
    signal: AbortSignal,
    task: () => Promise<T>,
  ): Promise<T> {
    try {
      return await task();
    } catch (error) {
      // 调用方自己取消的，原因要原样带回去。
      if (signal.aborted) throw signal.reason;
      throw toLibraryError(toConnectorError(error, operation, logger));
    }
  }

  return {
    open: (ref, options) =>
      run("open-document", options.signal, () => {
        if (ref.connector !== connectorId) throw new ConnectorError("not-found");
        return sessions.documents(ref.accountId, (documents) =>
          documents.open({ remoteId: ref.remoteId, remoteType: ref.remoteType }, options),
        );
      }),
    search: ({ accountId, terms, limit, signal }) =>
      run("search-documents", signal, () =>
        sessions.documents(accountId, async (documents, account) =>
          account.platform_search === 1
            ? ((await documents.search?.(terms, limit, signal)) ?? [])
            : [],
        ),
      ),
    // 打开原文比列目录费次数得多，只管住列目录，上限就形同虚设。
    async automaticHolds() {
      try {
        const now = Date.now();
        const rows = (await database.read(listAccounts, [])).filter(
          (row) => row.connector_id === connectorId && row.state === "signed-in",
        );
        const issues = await Promise.all(
          rows.map(async (row) => budgetIssue(row, await usage.usedThisMonth(row.id), now)),
        );
        return issues.flatMap((issue, index) =>
          issue ? [{ accountId: rows[index]!.id, until: issue.retryAt }] : [],
        );
      } catch (error) {
        throw toLibraryError(toConnectorError(error, "check-budget", logger));
      }
    },
  };
}
