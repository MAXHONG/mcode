import type { SqliteMigration } from "@mcode/shared/sqlite-migrations";

/**
 * 已发布的 SQL 参与校验和计算，一个字都不能改；结构变化只能在末尾追加新的迁移。
 * 时间都是毫秒，id 都是本机生成的随机值，remote_id、mark、request 由连接器编码，这里不解析。
 *
 * tasks.claims：换过几次手；内存里读到的内容只在没有别的进程接过手时沿用。
 * tasks.talking：停住或等着的时候用户又说了话，还没有回答完，或新计划还没有决定；这时“接着做”不能照原来的计划写。
 * tasks.plan_note、running_at：同意过的计划里 AI 写的话，和这一次从什么时候开始写；declined 是计划点了“先不做”；
 *   unhandled 是计划里就写明不处理的评论。
 * cards.aside：计划里要用户自己做的，和不处理的评论，同意以后写进任务。
 * messages.undo：AI 建议退回时，要退哪一次任务的哪几处。
 * named_documents：用户点名的文档；打开以后 document 是它在任务里的编号。
 * task_documents.reading：AI 看过多少；read_count、total_count、complete、unread 是从平台取回来多少，两回事。
 *   messages.reading 是回答那一刻各篇看过多少。
 * task_documents.version_state：saved 存好了；none 存不了、不用问；failed 没存成，等用户决定；waived 用户同意
 *   只靠原值退回；forbidden 只能查看，不改。
 * task_documents.restore：整篇退回时，approved 用户勾了、还没退，tried 已经试过；others_agreed 是用户勾的时候
 *   已经知道别人后来改的会（或可能会）一起退掉。
 * items：计划里的一项。work 是要做的事，places 是其中的每一处，同意或不同意以后拆成 changes；dangers 是出计划时
 *   程序发现的几种危险。grid、labels 是工作表名和各列的名字，和 columns 一一对应；added_at 是新的行加在哪里；
 *   written_later 是同意以后才写内容的，包括后来从里面挪出去单独问的。
 * compositions：同意之后才由模型写出来的一批内容，targets 是它们在 items.work 里的下标。
 * changes：用户看到的一处，target 是它在 items.work 里的下标。steps：一次平台写请求，body 是请求和每一处的原值。
 * steps.first_id：一处要几次请求才做得完时，第一次的那一步；follows 表示后面还有。
 * marks：自己写过之后，原来读到的摘要对应现在的位置和摘要，免得把自己写的当成别人改的。
 */
export const DOCUMENT_ASSISTANT_MIGRATIONS: readonly SqliteMigration[] = [
  {
    id: "0001_document_assistant_init",
    appVersion: "4.6.0",
    touchedTables: [
      "threads",
      "tasks",
      "messages",
      "requests",
      "named_documents",
      "task_documents",
      "cards",
      "items",
      "compositions",
      "changes",
      "steps",
      "marks",
      "locks",
      "page_accounts",
      "first_uses",
      "recent_documents",
      "settings",
    ],
    sql: `
CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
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
CREATE INDEX idx_tasks_thread ON tasks(thread_id, started_at);
CREATE INDEX idx_tasks_state ON tasks(state);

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
);
CREATE INDEX idx_messages_thread ON messages(thread_id);
CREATE INDEX idx_messages_task ON messages(task_id);

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  digest TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_requests_task ON requests(task_id);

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
  comment_ids TEXT,
  PRIMARY KEY (task_id, number)
);
CREATE INDEX idx_task_documents_remote ON task_documents(connector, remote_id);
CREATE INDEX idx_task_documents_library ON task_documents(library_id);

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
CREATE INDEX idx_cards_task ON cards(task_id);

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
CREATE INDEX idx_items_task ON items(task_id, position);

CREATE TABLE compositions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  targets TEXT NOT NULL,
  change TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_compositions_task ON compositions(task_id);
CREATE INDEX idx_compositions_item ON compositions(item_id);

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
CREATE INDEX idx_changes_task ON changes(task_id, state);
CREATE INDEX idx_changes_item ON changes(item_id, target);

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
CREATE INDEX idx_steps_task ON steps(task_id, state);
CREATE INDEX idx_steps_item ON steps(item_id);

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
CREATE INDEX idx_marks_now ON marks(task_id, document, grid_id, now_id);

CREATE TABLE locks (
  connector TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (connector, remote_id)
);

CREATE TABLE page_accounts (
  connector TEXT NOT NULL,
  page_key TEXT NOT NULL,
  account_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (connector, page_key)
);

CREATE TABLE first_uses (
  connector TEXT NOT NULL,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  PRIMARY KEY (connector, account_id, provider_id)
);

CREATE TABLE recent_documents (
  library_id TEXT PRIMARY KEY,
  opened_at INTEGER NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    id: "0002_document_assistant_reading",
    appVersion: "4.7.1",
    touchedTables: ["messages", "task_documents"],
    sql: `
ALTER TABLE messages ADD COLUMN reading TEXT;
ALTER TABLE task_documents ADD COLUMN reading TEXT;
`,
  },
];
