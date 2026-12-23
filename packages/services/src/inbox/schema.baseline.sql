CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  connector_id TEXT NOT NULL,
  complete_until INTEGER,
  last_message_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE agent_contacts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  code TEXT,
  added_at INTEGER NOT NULL,
  last_asked_at INTEGER,
  UNIQUE (account_id, agent_id)
);

CREATE TABLE agent_questions (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL REFERENCES agent_contacts(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  asked_at INTEGER NOT NULL,
  replies_after INTEGER NOT NULL,
  state TEXT NOT NULL,
  issue TEXT,
  checking_by TEXT,
  checking_at INTEGER
);

CREATE TABLE agent_replies (
  question_id TEXT NOT NULL REFERENCES agent_questions(id) ON DELETE CASCADE,
  remote_id TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  text TEXT NOT NULL,
  readable INTEGER NOT NULL,
  PRIMARY KEY (question_id, remote_id)
);

CREATE TABLE auto_replies (
  message_id TEXT PRIMARY KEY,
  rule_id TEXT REFERENCES rules(id) ON DELETE SET NULL,
  rule_name TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  rule_enabled_at INTEGER NOT NULL,
  sent_at INTEGER NOT NULL
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  remote_id TEXT NOT NULL,
  title TEXT NOT NULL,
  title_search TEXT NOT NULL,
  kind TEXT NOT NULL,
  url TEXT,
  mode TEXT NOT NULL DEFAULT 'auto',
  muted INTEGER NOT NULL DEFAULT 0,
  unreadable TEXT,
  last_message_at INTEGER,
  digest_through INTEGER,
  UNIQUE (account_id, remote_id)
);

CREATE TABLE digests (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  from_at INTEGER NOT NULL,
  to_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  issue TEXT,
  points TEXT NOT NULL DEFAULT '[]',
  todos TEXT NOT NULL DEFAULT '[]',
  message_count INTEGER NOT NULL DEFAULT 0,
  incomplete INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL UNIQUE REFERENCES items(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  text TEXT NOT NULL,
  written_by TEXT NOT NULL,
  status TEXT NOT NULL,
  issue TEXT,
  citations TEXT NOT NULL DEFAULT '[]',
  based_on_message_id TEXT NOT NULL,
  instruction TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  thread_id TEXT,
  category TEXT NOT NULL,
  category_edited INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  snoozed_until INTEGER,
  seen_at INTEGER,
  summary TEXT,
  summary_search TEXT NOT NULL DEFAULT '',
  todos TEXT NOT NULL DEFAULT '[]',
  question TEXT,
  first_message_id TEXT NOT NULL,
  first_message_at INTEGER NOT NULL,
  last_message_id TEXT NOT NULL,
  last_message_at INTEGER NOT NULL,
  message_count INTEGER NOT NULL,
  content_revision INTEGER NOT NULL DEFAULT 1,
  triage TEXT NOT NULL,
  triage_issue TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  queued_at INTEGER NOT NULL,
  run_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT,
  claimed_at INTEGER,
  UNIQUE (kind, target_id)
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  remote_id TEXT NOT NULL,
  thread_id TEXT,
  item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
  sender_id TEXT NOT NULL,
  sender_name TEXT,
  sender_kind TEXT NOT NULL,
  mine INTEGER NOT NULL,
  mentions_me INTEGER NOT NULL,
  mentions_all INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  truncated INTEGER NOT NULL,
  quote TEXT,
  attachments TEXT NOT NULL,
  search_text TEXT NOT NULL,
  recalled INTEGER NOT NULL DEFAULT 0,
  read INTEGER,
  sent_here TEXT,
  from_history INTEGER NOT NULL DEFAULT 0,
  refreshed_at INTEGER,
  UNIQUE (conversation_id, remote_id)
);

CREATE TABLE model_requests (
  day TEXT PRIMARY KEY,
  count INTEGER NOT NULL
);

CREATE TABLE rules (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  conditions TEXT NOT NULL,
  text TEXT NOT NULL,
  interval_hours INTEGER NOT NULL,
  enabled_at INTEGER,
  stopped TEXT,
  sent_count INTEGER NOT NULL DEFAULT 0,
  last_sent_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE "schema_migration" (id text primary key, checksum text not null, app_version text, "applied_at" integer not null);

CREATE TABLE sends (
  request_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
  item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  draft_id TEXT,
  last_message_id TEXT,
  text TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL,
  uncertain INTEGER NOT NULL DEFAULT 0,
  issue TEXT,
  remote_message_id TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE skipped_ranges (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  from_at INTEGER NOT NULL,
  to_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, from_at, to_at)
);

CREATE INDEX idx_agent_questions_contact ON agent_questions(contact_id, asked_at);

CREATE INDEX idx_auto_replies_conversation ON auto_replies(conversation_id, sent_at);

CREATE INDEX idx_digests_conversation ON digests(conversation_id, created_at);

CREATE UNIQUE INDEX idx_digests_daily ON digests(conversation_id, from_at) WHERE kind = 'daily';

CREATE INDEX idx_items_conversation ON items(conversation_id, last_message_at);

CREATE INDEX idx_items_status ON items(status, last_message_at);

CREATE INDEX idx_messages_item ON messages(item_id);

CREATE INDEX idx_messages_time ON messages(conversation_id, sent_at);

CREATE INDEX idx_sends_conversation ON sends(conversation_id, started_at);

CREATE INDEX idx_sends_item ON sends(item_id);

CREATE UNIQUE INDEX idx_sends_sending ON sends(item_id) WHERE status = 'sending';
