import { access, mkdir, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { StatementSync } from "node:sqlite";
import { ConnectorError } from "@mcode/shared";
import { sqliteMigrations } from "@mcode/shared/sqlite-migrations";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { DOCUMENT_ASSISTANT_MIGRATIONS } from "./migrations.js";

// 打包工具会去掉静态 import 的 node: 前缀，而 node:sqlite 没有无前缀的名字。
const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
export type AssistantDb = InstanceType<typeof DatabaseSync>;

const BUSY_TIMEOUT_MS = 5_000;

const statements = new WeakMap<AssistantDb, Map<string, StatementSync>>();

/** 一批两千处，每一处都要写几次：固定的语句只编译一次。拼出来的 SQL 不要用它。 */
export function statement(db: AssistantDb, sql: string): StatementSync {
  let known = statements.get(db);
  if (!known) statements.set(db, (known = new Map()));
  let prepared = known.get(sql);
  if (!prepared) known.set(sql, (prepared = db.prepare(sql)));
  return prepared;
}

/**
 * document-assistant.sqlite 的唯一连接。没有用过的人没有这个文件：读写时发现它不存在就返回 absent，
 * 只有第一次说话或记住一个选择时走 create 才会建。读写函数都是同步的，事务里不可能等待网络。
 */
export class AssistantDatabase {
  private session: { path: string; db: Promise<AssistantDb> } | null = null;
  private closed = false;

  constructor(
    private readonly dataDir: () => string,
    private readonly logger: ServiceLogger,
    /** 打开了一个库：可能是以前就有，也可能刚建好，或用户换了数据目录。 */
    private readonly onOpened: () => void,
  ) {}

  async exists(): Promise<boolean> {
    return this.session?.path === this.path() || (await fileExists(this.path()));
  }

  async read<T>(run: (db: AssistantDb) => T, absent: T): Promise<T> {
    return (await this.exists()) ? run(await this.connect()) : absent;
  }

  async write<T>(run: (db: AssistantDb) => T, absent: T): Promise<T> {
    return (await this.exists()) ? this.transact(run) : absent;
  }

  create<T>(run: (db: AssistantDb) => T): Promise<T> {
    return this.transact(run);
  }

  /** 删掉的原值不能还留在 -wal 里；secure_delete 只管主文件。 */
  async scrub(): Promise<void> {
    await this.read((db) => db.exec("PRAGMA wal_checkpoint(TRUNCATE)"), undefined);
  }

  async close(): Promise<void> {
    this.closed = true;
    const session = this.session;
    this.session = null;
    await closeWhenOpen(session?.db);
  }

  private path(): string {
    return join(this.dataDir(), "document-assistant.sqlite");
  }

  /** 先读后写的事务必须一开始就拿写锁，否则 WAL 下升级锁会直接报忙。 */
  private async transact<T>(run: (db: AssistantDb) => T): Promise<T> {
    const db = await this.connect();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  private connect(): Promise<AssistantDb> {
    if (this.closed) return Promise.reject(new ConnectorError("interrupted"));
    const path = this.path();
    if (this.session?.path === path) return this.session.db;
    const previous = this.session;
    const session = { path, db: openDatabase(path, this.logger) };
    this.session = session;
    session.db.then(this.onOpened, () => {
      // 打开失败不保留，下一次调用重新尝试。
      if (this.session === session) this.session = null;
    });
    void closeWhenOpen(previous?.db);
    return session.db;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    // 没有权限之类的问题不能当作“还没有用过”。
    throw error;
  }
}

async function closeWhenOpen(db: Promise<AssistantDb> | undefined): Promise<void> {
  await db?.then(
    (opened) => opened.close(),
    () => undefined,
  );
}

async function openDatabase(path: string, logger: ServiceLogger): Promise<AssistantDb> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // 先以 0600 建好空文件；SQLite 的 -wal 和 -shm 沿用主文件权限。
  await (await open(path, "a", 0o600)).close();
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA journal_mode = WAL");
    // 步骤要先落盘再发出：断电以后账本里没有，就会把发过的当成没发过。
    db.exec("PRAGMA synchronous = FULL");
    // 清掉的原值和移除的对话不能还留在文件的空闲页里。
    db.exec("PRAGMA secure_delete = ON");
    const result = await sqliteMigrations.migrate(db, DOCUMENT_ASSISTANT_MIGRATIONS, {
      database: "document_assistant",
      backupDirectories: [join(dirname(dirname(path)), "backup")],
    });
    if (result.backupSkipped)
      logger.warn(undefined, "document assistant migration backup skipped", {
        applied: result.applied,
      });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
