import type { SqliteMigration } from "@mcode/shared/sqlite-migrations";

/** 已发布的 SQL 参与校验和计算，一个字都不能改；结构变化只能在末尾追加新的迁移。 */
export const LIBRARY_MIGRATIONS: readonly SqliteMigration[] = [
  {
    id: "0001_library_init",
    appVersion: "4.4.0",
    touchedTables: ["documents", "points", "removed_points", "duplicates", "rules", "settings"],
    sql: `
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  source_kind TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_path TEXT,
  source_url TEXT,
  source_state TEXT NOT NULL DEFAULT 'current',
  source_modified_at INTEGER NOT NULL,
  file_name TEXT NOT NULL,
  format TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  read_hash TEXT,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  doc_type TEXT,
  department TEXT,
  date_from TEXT,
  date_to TEXT,
  date_text TEXT,
  keywords TEXT NOT NULL DEFAULT '[]',
  edited_fields TEXT NOT NULL DEFAULT '[]',
  starred INTEGER NOT NULL DEFAULT 0,
  search_title TEXT NOT NULL DEFAULT '',
  search_keywords TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  department_key TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  issue_code TEXT,
  issue_detail TEXT,
  content_revision INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  queued_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER,
  claimed_by TEXT,
  claimed_at INTEGER,
  progress_done INTEGER NOT NULL DEFAULT 0,
  progress_total INTEGER NOT NULL DEFAULT 0,
  imported_at INTEGER NOT NULL,
  read_at INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE (source_kind, source_key)
);
CREATE INDEX idx_documents_hash ON documents(content_hash);
CREATE INDEX idx_documents_queue ON documents(status, queued_at);

CREATE TABLE points (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  text TEXT NOT NULL,
  date_from TEXT,
  date_to TEXT,
  date_text TEXT,
  department TEXT,
  department_key TEXT,
  section TEXT,
  anchor TEXT,
  quote TEXT,
  origin_key TEXT,
  origin_text TEXT,
  edited INTEGER NOT NULL DEFAULT 0,
  search_text TEXT NOT NULL
);
CREATE INDEX idx_points_document ON points(document_id, position);
CREATE INDEX idx_points_department ON points(department_key, document_id) WHERE department_key IS NOT NULL;

CREATE TABLE removed_points (
  id INTEGER PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  origin_key TEXT NOT NULL,
  origin_text TEXT NOT NULL,
  section TEXT
);
CREATE INDEX idx_removed_points_document ON removed_points(document_id);

CREATE TABLE duplicates (
  source_kind TEXT NOT NULL,
  source_key TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  source_path TEXT,
  file_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  PRIMARY KEY (source_kind, source_key)
);
CREATE INDEX idx_duplicates_document ON duplicates(document_id);

CREATE TABLE rules (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    id: "0002_library_remote_sources",
    appVersion: "4.5.0",
    touchedTables: [
      "remote_accounts",
      "remote_scopes",
      "remote_documents",
      "remote_memberships",
      "remote_exclusions",
    ],
    sql: `
CREATE TABLE remote_accounts (
  connector TEXT NOT NULL,
  account_id TEXT NOT NULL,
  issue_code TEXT NOT NULL,
  blocked_until INTEGER NOT NULL,
  PRIMARY KEY (connector, account_id)
);

CREATE TABLE remote_scopes (
  id TEXT PRIMARY KEY,
  connector TEXT NOT NULL,
  account_id TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  name TEXT NOT NULL,
  search_name TEXT NOT NULL,
  url TEXT,
  read_policy TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  complete_generation INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER,
  issue_code TEXT,
  issue_detail TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (connector, account_id, remote_id)
);

CREATE TABLE remote_documents (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  connector TEXT NOT NULL,
  account_id TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  remote_type TEXT NOT NULL,
  version TEXT NOT NULL,
  read_digest TEXT,
  read_issue_code TEXT,
  read_issue_detail TEXT,
  queued_for TEXT,
  auto_read_at INTEGER,
  denied_at INTEGER,
  opened_at INTEGER,
  seen_at INTEGER NOT NULL,
  UNIQUE (connector, account_id, remote_id)
);

CREATE TABLE remote_memberships (
  scope_id TEXT NOT NULL REFERENCES remote_scopes(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  search_path TEXT NOT NULL,
  generation INTEGER NOT NULL,
  PRIMARY KEY (scope_id, document_id)
);
CREATE INDEX idx_remote_memberships_document ON remote_memberships(document_id);

CREATE TABLE remote_exclusions (
  connector TEXT NOT NULL,
  account_id TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (connector, account_id, remote_id)
);
`,
  },
];
