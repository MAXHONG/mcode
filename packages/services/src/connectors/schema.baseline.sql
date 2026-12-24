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
, messages_state TEXT NOT NULL DEFAULT 'stopped', messages_issue TEXT, messages_checked_at INTEGER, messages_failures INTEGER NOT NULL DEFAULT 0, next_messages_at INTEGER, watched_at INTEGER, sources_pending INTEGER NOT NULL DEFAULT 0);

CREATE TABLE leases (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  holder TEXT,
  epoch INTEGER NOT NULL DEFAULT 0,
  renewed_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE "schema_migration" (id text primary key, checksum text not null, app_version text, "applied_at" integer not null);

CREATE TABLE usage (
  account_id TEXT NOT NULL,
  month TEXT NOT NULL,
  calls INTEGER NOT NULL,
  PRIMARY KEY (account_id, month)
);

CREATE UNIQUE INDEX idx_accounts_identity ON accounts(connector_id, identity_digest)
  WHERE identity_digest IS NOT NULL;
