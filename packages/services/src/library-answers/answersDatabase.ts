import { mkdir, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { LibraryError } from "@mcode/shared";
import { sqliteMigrations, type SqliteMigration } from "@mcode/shared/sqlite-migrations";

// 打包会去掉静态 import 的 node: 前缀，而 sqlite 只能带前缀加载。
const sqlite = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** 已发布的 SQL 不能修改（按内容校验），只能追加新的迁移。 */
export const LIBRARY_ANSWERS_MIGRATIONS: readonly SqliteMigration[] = [
  {
    id: "0001_library_answers",
    appVersion: "4.4.0",
    touchedTables: ["conversations", "turns"],
    sql: `
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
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
`,
  },
];

/** answers.sqlite 的唯一连接。第一次使用才建库；关闭后不再打开。 */
export class AnswersDatabase {
  private session: { directory: string; db: Promise<DatabaseSync> } | null = null;
  private readonly retired: Promise<void>[] = [];
  private closed = false;

  constructor(
    private readonly dataDir: () => string,
    private readonly events: {
      /** 每次打开一个库后调用一次，在第一次读写之前。 */
      opened(db: DatabaseSync): void;
      /** 更换数据目录时旧库还可能有回答在写，等它们结束再关闭。 */
      idle(): Promise<unknown>;
    },
  ) {}

  open(): Promise<DatabaseSync> {
    if (this.closed) return Promise.reject(new LibraryError("interrupted"));
    const directory = this.dataDir();
    if (this.session?.directory === directory) return this.session.db;
    const previous = this.session;
    if (previous) this.retired.push(this.events.idle().then(() => closeWhenOpen(previous.db)));
    const db = connect(directory, this.events.opened);
    const session = { directory, db };
    this.session = session;
    // 打开失败不保留，下一次调用重新尝试。
    db.catch(() => {
      if (this.session === session) this.session = null;
    });
    return db;
  }

  async close(): Promise<void> {
    this.closed = true;
    const session = this.session;
    this.session = null;
    await Promise.all([...this.retired, closeWhenOpen(session?.db)]);
  }
}

async function closeWhenOpen(db: Promise<DatabaseSync> | undefined): Promise<void> {
  await db?.then(
    (opened) => opened.close(),
    () => undefined,
  );
}

async function connect(
  directory: string,
  opened: (db: DatabaseSync) => void,
): Promise<DatabaseSync> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "answers.sqlite");
  // 问答里有公司资料：先以 0600 建好空文件，SQLite 的 -wal 和 -shm 沿用主文件权限。
  await (await open(path, "a", 0o600)).close();
  const db = new sqlite.DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    await sqliteMigrations.migrate(db, LIBRARY_ANSWERS_MIGRATIONS, {
      database: "library_answers",
      backupDirectories: [join(dirname(directory), "backup")],
    });
    opened(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
