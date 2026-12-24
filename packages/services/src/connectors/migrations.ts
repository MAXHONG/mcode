import type { SqliteMigration } from "@mcode/shared/sqlite-migrations";

/**
 * 已发布的 SQL 参与校验和计算，一个字都不能改；结构变化只能在末尾追加新的迁移。
 *
 * accounts.state：signed-in；expired 平台说登录失效，凭证留着供重新登录时沿用；
 * signed-out 用户退出；removed 用户移除，行留着，同一个人再次连接时能认回文档。
 * accounts.messages_*：收消息的状态，和文档同步的 issue、sync_* 互不影响。
 * accounts.grants：4.5.0 把没有勾选的项也记成 missing；从 0002 起只有勾选过、没拿到的才是，
 * 因此升级时去掉，否则重新登录会多要授权。
 * accounts.sources_pending：第一次连接还没有替用户选过知识库。不能从授权和来源去猜：拿到过又被收回的也是
 * missing，来源也可能是用户自己删的。升级上来的账号都是 0。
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
  {
    id: "0002_connectors_messages",
    appVersion: "4.6.0",
    touchedTables: ["accounts"],
    sql: `
ALTER TABLE accounts ADD COLUMN messages_state TEXT NOT NULL DEFAULT 'stopped';
ALTER TABLE accounts ADD COLUMN messages_issue TEXT;
ALTER TABLE accounts ADD COLUMN messages_checked_at INTEGER;
ALTER TABLE accounts ADD COLUMN messages_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN next_messages_at INTEGER;
ALTER TABLE accounts ADD COLUMN watched_at INTEGER;
UPDATE accounts SET grants = (
  SELECT json_group_array(json(value)) FROM json_each(accounts.grants)
  WHERE json_extract(value, '$.state') <> 'missing'
) WHERE EXISTS (
  SELECT 1 FROM json_each(accounts.grants) WHERE json_extract(value, '$.state') <> 'missing'
);
`,
  },
  {
    id: "0003_connectors_sources_pending",
    appVersion: "4.7.1",
    touchedTables: ["accounts"],
    sql: `
ALTER TABLE accounts ADD COLUMN sources_pending INTEGER NOT NULL DEFAULT 0;
`,
  },
];
