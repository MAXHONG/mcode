CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE "schema_migration" (id text primary key, checksum text not null, app_version text, "applied_at" integer not null);

CREATE TABLE turns (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  status TEXT NOT NULL,
  stage TEXT,
  answer TEXT NOT NULL DEFAULT '',
  citations TEXT NOT NULL DEFAULT '[]',
  coverage TEXT,
  issue TEXT,
  model TEXT,
  owner TEXT NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE INDEX idx_turns_conversation ON turns(conversation_id);

CREATE UNIQUE INDEX idx_turns_one_running ON turns(conversation_id) WHERE status = 'running';
