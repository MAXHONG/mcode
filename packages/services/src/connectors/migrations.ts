import type { SqliteMigration } from "@mcode/shared/sqlite-migrations";

/**
 * 已发布的 SQL 参与校验和计算，一个字都不能改；结构变化只能在末尾追加新的迁移。
 *
 * accounts.state：signed-in；expired 平台说登录失效，凭证留着供重新登录时沿用；
 * signed-out 用户退出；removed 用户移除，行留着，同一个人再次连接时能认回文档。
 */
export const CONNECTORS_MIGRATIONS: readonly SqliteMigration[] = [
  {
    id: "0001_connectors_init",
    appVersion: "4.5.0",
    touchedTables: ["accounts", "leases", "usage"],
    sql: `
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  connector_id TEXT NOT NULL,
  identity_digest TEXT,
  name TEXT,
  organization TEXT,
  state TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  platform_search INTEGER NOT NULL DEFAULT 1,
  monthly_budget INTEGER,
  grants TEXT NOT NULL DEFAULT '[]',
  issue TEXT,
  credential_revision INTEGER NOT NULL DEFAULT 0,
  credential_stored INTEGER NOT NULL DEFAULT 0,
  sync_requested_at INTEGER,
  sync_request TEXT,
  sync_started_at INTEGER,
  sync_source_id TEXT,
  sync_failures INTEGER NOT NULL DEFAULT 0,
  sync_calls INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER,
  next_sync_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_accounts_identity ON accounts(connector_id, identity_digest)
  WHERE identity_digest IS NOT NULL;

CREATE TABLE leases (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  holder TEXT,
  epoch INTEGER NOT NULL DEFAULT 0,
  renewed_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE usage (
  account_id TEXT NOT NULL,
  month TEXT NOT NULL,
  calls INTEGER NOT NULL,
  PRIMARY KEY (account_id, month)
);
`,
  },
];
