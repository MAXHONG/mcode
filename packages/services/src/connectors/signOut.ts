import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { AccountDirectories } from "./accountDirectories.js";
import type { AccountSessions } from "./accountSessions.js";
import {
  type AccountRow,
  endAccount,
  getAccount,
  hasEnded,
  markCredentialDeleted,
} from "./accountStore.js";
import type { CredentialVault } from "./credentialVault.js";
import type { ConnectorsDatabase } from "./database.js";
import type { ConnectorsTimings } from "./timings.js";

export interface SignOutDependencies {
  database: ConnectorsDatabase;
  vault: CredentialVault;
  directories: AccountDirectories;
  sessions: AccountSessions;
  coordinator: { stopAccount(accountId: string): Promise<void>; wake(): void };
  timings: ConnectorsTimings;
  logger: ServiceLogger;
  onChanged(): void;
}

/**
 * 先改状态，所有进程都会停下；再删本机凭证；然后去平台撤销，最后删官方工具的目录。
 * 凭据文件坏了时账号照样退出，没删成的之后由 SyncCoordinator 补删，这里如实报错。
 */
export async function signOutAccount(deps: SignOutDependencies, row: AccountRow): Promise<void> {
  const { database, vault, directories, sessions, coordinator } = deps;
  await database.write((db) => endAccount(db, row.id, "signed-out", Date.now()), undefined);
  deps.onChanged();
  await coordinator.stopAccount(row.id);
  await sessions.close(row.id);
  try {
    if (row.credential_stored === 1) {
      const secrets = await vault.take(row.id);
      await database.write((db) => markCredentialDeleted(db, row.id), undefined);
      if (secrets && row.state === "signed-in")
        await sessions.revoke(row, secrets, deps.timings.revokeMs);
    }
  } finally {
    const latest = await database.read((db) => getAccount(db, row.id), null);
    // 等平台撤销的这几秒里，用户可能又登录了同一个账号。
    if (!latest || hasEnded(latest)) await directories.discard(directories.account(row.id));
  }
  coordinator.wake();
  deps.logger.info(undefined, "connector signed out", {
    connector: row.connector_id,
    account: row.id,
  });
}
