import { ConnectorError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { RemoteDocumentReader } from "#src/library/remote.js";
import type { AccountSessions } from "./accountSessions.js";
import { toConnectorError } from "./failure.js";
import { toLibraryError } from "./libraryIssues.js";

/**
 * 资料库要读在线文档时回头调用这里。用户停用的只是后台同步，打开原文、回答问题和整理
 * 仍然可用；退出登录后一律报 source-signed-out。
 */
export function createRemoteReader(
  connectorId: string,
  sessions: AccountSessions,
  logger: ServiceLogger,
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
  };
}
