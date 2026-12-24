CREATE TABLE cards (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  digest TEXT NOT NULL,
  body TEXT NOT NULL,
  aside TEXT,
  state TEXT NOT NULL DEFAULT 'open',
  accepted TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE changes (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  document INTEGER NOT NULL,
  target INTEGER NOT NULL,
  column_id TEXT,
  action TEXT NOT NULL,
  spot TEXT NOT NULL,
  state TEXT NOT NULL,
  undoing INTEGER NOT NULL DEFAULT 0,
  undo_round INTEGER NOT NULL DEFAULT 0,
  before TEXT,
  after TEXT,
  shown TEXT,
  undoable INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  expects TEXT,
  issue TEXT,
  step_id TEXT,
  at INTEGER
);

CREATE TABLE compositions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  targets TEXT NOT NULL,
  change TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE first_uses (
  connector TEXT NOT NULL,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  PRIMARY KEY (connector, account_id, provider_id)
);

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
  position INTEGER NOT NULL,
  document INTEGER NOT NULL,
  action TEXT NOT NULL,
  text TEXT NOT NULL,
  count INTEGER NOT NULL,
  max_places INTEGER NOT NULL,
  hidden INTEGER NOT NULL,
  effects TEXT NOT NULL DEFAULT '[]',
  grid_id TEXT,
  grid TEXT,
  columns TEXT NOT NULL DEFAULT '[]',
  labels TEXT NOT NULL DEFAULT '[]',
  added_at TEXT,
  written_later INTEGER NOT NULL DEFAULT 0,
  danger TEXT,
  dangers TEXT NOT NULL DEFAULT '[]',
  work TEXT,
  places TEXT,
  state TEXT NOT NULL,
  approved_at INTEGER
);

CREATE TABLE locks (
  connector TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (connector, remote_id)
);

CREATE TABLE marks (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  document INTEGER NOT NULL,
  grid_id TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  seen TEXT NOT NULL,
  now_id TEXT NOT NULL,
  now_mark TEXT NOT NULL,
  PRIMARY KEY (task_id, document, grid_id, ref_id, seen)
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  rows_id TEXT,
  guides TEXT NOT NULL DEFAULT '[]',
  undo TEXT,
  handled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
, reading TEXT);

CREATE TABLE named_documents (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  url TEXT,
  library_id TEXT,
  connector TEXT,
  account_id TEXT,
  document INTEGER,
  PRIMARY KEY (task_id, position)
);

CREATE TABLE page_accounts (
  connector TEXT NOT NULL,
  page_key TEXT NOT NULL,
  account_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (connector, page_key)
);

CREATE TABLE recent_documents (
  library_id TEXT PRIMARY KEY,
  opened_at INTEGER NOT NULL
);

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  digest TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE "schema_migration" (id text primary key, checksum text not null, app_version text, "applied_at" integer not null);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE steps (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  document INTEGER NOT NULL,
  first_id TEXT,
  follows INTEGER NOT NULL DEFAULT 0,
  needs_grant TEXT NOT NULL,
  resend TEXT NOT NULL,
  body TEXT,
  state TEXT NOT NULL,
  outcome TEXT,
  issue TEXT,
  resent INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL,
  settled_at INTEGER
);

CREATE TABLE task_documents (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  connector TEXT,
  account_id TEXT,
  remote_id TEXT,
  remote_type TEXT,
  url TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  library_id TEXT,
  role TEXT NOT NULL,
  read_count INTEGER NOT NULL DEFAULT 0,
  total_count INTEGER,
  complete INTEGER NOT NULL DEFAULT 1,
  unread INTEGER NOT NULL DEFAULT 0,
  version_state TEXT,
  version_id TEXT,
  version_at INTEGER,
  restorable INTEGER NOT NULL DEFAULT 0,
  restore TEXT,
  others_agreed INTEGER NOT NULL DEFAULT 0,
  comment_grant TEXT,
  comment_ids TEXT, reading TEXT,
  PRIMARY KEY (task_id, number)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  state TEXT NOT NULL,
  undoing TEXT,
  undo_round INTEGER NOT NULL DEFAULT 0,
  state_before_card TEXT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  stop TEXT,
  stop_requested INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT,
  claimed_at INTEGER,
  claims INTEGER NOT NULL DEFAULT 0,
  rounds INTEGER NOT NULL DEFAULT 0,
  worked_ms INTEGER NOT NULL DEFAULT 0,
  reading_document INTEGER,
  comments_declined INTEGER NOT NULL DEFAULT 0,
  declined INTEGER NOT NULL DEFAULT 0,
  talking INTEGER NOT NULL DEFAULT 0,
  plan_note TEXT,
  running_at INTEGER,
  note TEXT,
  todos TEXT NOT NULL DEFAULT '[]',
  new_comments INTEGER NOT NULL DEFAULT 0,
  unhandled TEXT NOT NULL DEFAULT '[]',
  originals_until INTEGER,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_cards_task ON cards(task_id);

CREATE INDEX idx_changes_item ON changes(item_id, target);

CREATE INDEX idx_changes_task ON changes(task_id, state);

CREATE INDEX idx_compositions_item ON compositions(item_id);

CREATE INDEX idx_compositions_task ON compositions(task_id);

CREATE INDEX idx_items_task ON items(task_id, position);

CREATE INDEX idx_marks_now ON marks(task_id, document, grid_id, now_id);

CREATE INDEX idx_messages_task ON messages(task_id);

CREATE INDEX idx_messages_thread ON messages(thread_id);

CREATE INDEX idx_requests_task ON requests(task_id);

CREATE INDEX idx_steps_item ON steps(item_id);

CREATE INDEX idx_steps_task ON steps(task_id, state);

CREATE INDEX idx_task_documents_library ON task_documents(library_id);

CREATE INDEX idx_task_documents_remote ON task_documents(connector, remote_id);

CREATE INDEX idx_tasks_state ON tasks(state);

CREATE INDEX idx_tasks_thread ON tasks(thread_id, started_at);
