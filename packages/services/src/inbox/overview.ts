import type { InboxOverview } from "@mcode/shared";
import type { ConnectorMessaging, MessagingAccount } from "#src/connectors/messages.js";
import { toAccountState } from "./accountState.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { countItems } from "./itemList.js";
import { countJobs } from "./jobStore.js";
import { requestsToday } from "./modelRequests.js";
import { DEFAULT_SETTINGS, readSettings } from "./settingsStore.js";

export async function readOverview(
  database: InboxDatabase,
  messaging: ConnectorMessaging,
): Promise<InboxOverview> {
  const accounts = await messaging.accounts();
  // 没有授权消息的账号：不碰数据库，界面也不显示入口。
  if (accounts.length === 0) return summarize(null, []);
  return database.read((db) => summarize(db, accounts), summarize(null, accounts));
}

function summarize(db: InboxDb | null, accounts: readonly MessagingAccount[]): InboxOverview {
  const now = Date.now();
  return {
    accounts: accounts.map((account) => toAccountState(db, account)),
    counts: db
      ? countItems(db, now)
      : { attention: 0, reply: 0, action: 0, info: 0, other: 0, snoozed: 0 },
    settings: db ? readSettings(db) : { ...DEFAULT_SETTINGS },
    requestsToday: db ? requestsToday(db, now) : 0,
    processing: db ? countJobs(db, now) : 0,
  };
}
