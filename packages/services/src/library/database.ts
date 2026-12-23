import { mkdir, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { LibraryError } from "@mcode/shared";
import { sqliteMigrations } from "@mcode/shared/sqlite-migrations";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { LIBRARY_MIGRATIONS } from "./migrations.js";

// 打包工具会去掉静态 import 的 node: 前缀，而 node:sqlite 没有无前缀的名字。
const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
export type LibraryDb = InstanceType<typeof DatabaseSync>;

const BUSY_TIMEOUT_MS = 5_000;

/**
 * library.sqlite 的唯一连接。第一次读写才建库：SSH/WSL 远端也会装配这份服务，不能留下空库。
 * 读写函数都是同步的，事务里不可能等待模型或文件。
 */
export class LibraryDatabase {
  private session: { path: string; db: Promise<LibraryDb> } | null = null;
  private closed = false;

  constructor(
    private readonly dataDir: () => string,
    private readonly logger: ServiceLogger,
    /** 每次打开库时先做的修正，在第一次读写之前完成。 */
    private readonly repair: (db: LibraryDb) => void = () => undefined,
  ) {}

  async read<T>(run: (db: LibraryDb) => T): Promise<T> {
    return run(await this.connect());
  }

  /** 先读后写的事务必须一开始就拿写锁，否则 WAL 下升级锁会直接报忙。 */
  async write<T>(run: (db: LibraryDb) => T): Promise<T> {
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

  async close(): Promise<void> {
    this.closed = true;
    const session = this.session;
    this.session = null;
    await closeWhenOpen(session?.db);
  }

  private connect(): Promise<LibraryDb> {
    if (this.closed) return Promise.reject(new LibraryError("interrupted"));
    const path = join(this.dataDir(), "library.sqlite");
    if (this.session?.path === path) return this.session.db;
    const previous = this.session;
    const session = { path, db: openDatabase(path, this.logger, this.repair) };
    this.session = session;
    // 打开失败不保留，下一次调用重新尝试。
    session.db.catch(() => {
      if (this.session === session) this.session = null;
    });
    void closeWhenOpen(previous?.db);
    return session.db;
  }
}

async function closeWhenOpen(db: Promise<LibraryDb> | undefined): Promise<void> {
  await db?.then(
    (opened) => opened.close(),
    () => undefined,
  );
}

async function openDatabase(
  path: string,
  logger: ServiceLogger,
  repair: (db: LibraryDb) => void,
): Promise<LibraryDb> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // 先以 0600 建好空文件；SQLite 的 -wal 和 -shm 沿用主文件权限。
  await (await open(path, "a", 0o600)).close();
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    const result = await sqliteMigrations.migrate(db, LIBRARY_MIGRATIONS, {
      database: "library",
      backupDirectories: [join(dirname(dirname(path)), "backup")],
    });
    if (result.backupSkipped)
      logger.warn(undefined, "library migration backup skipped", { applied: result.applied });
    repair(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
