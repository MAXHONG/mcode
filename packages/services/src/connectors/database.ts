import { access, mkdir, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { ConnectorError } from "@mcode/shared";
import { sqliteMigrations } from "@mcode/shared/sqlite-migrations";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { CONNECTORS_MIGRATIONS } from "./migrations.js";

// 打包工具会去掉静态 import 的 node: 前缀，而 node:sqlite 没有无前缀的名字。
const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
export type ConnectorsDb = InstanceType<typeof DatabaseSync>;

const BUSY_TIMEOUT_MS = 5_000;

/**
 * connectors.sqlite 的唯一连接。没有连接过账号的用户没有这个文件：读写时发现它不存在就返回
 * absent，只有第一次登录成功走 create 才会建。读写函数都是同步的，事务里不可能等待网络。
 */
export class ConnectorsDatabase {
  private session: { path: string; db: Promise<ConnectorsDb> } | null = null;
  private closed = false;

  constructor(
    private readonly dataDir: () => string,
    private readonly logger: ServiceLogger,
    /** 打开了一个库：可能是启动时已有，也可能是刚登录，或用户换了数据目录。 */
    private readonly onOpened: () => void,
  ) {}

  async exists(): Promise<boolean> {
    return this.session?.path === this.path() || (await fileExists(this.path()));
  }

  async read<T>(run: (db: ConnectorsDb) => T, absent: T): Promise<T> {
    return (await this.exists()) ? run(await this.connect()) : absent;
  }

  async write<T>(run: (db: ConnectorsDb) => T, absent: T): Promise<T> {
    return (await this.exists()) ? this.transact(run) : absent;
  }

  create<T>(run: (db: ConnectorsDb) => T): Promise<T> {
    return this.transact(run);
  }

  async close(): Promise<void> {
    this.closed = true;
    const session = this.session;
    this.session = null;
    await closeWhenOpen(session?.db);
  }

  private path(): string {
    return join(this.dataDir(), "connectors.sqlite");
  }

  /** 先读后写的事务必须一开始就拿写锁，否则 WAL 下升级锁会直接报忙。 */
  private async transact<T>(run: (db: ConnectorsDb) => T): Promise<T> {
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

  private connect(): Promise<ConnectorsDb> {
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
    // 没有权限之类的问题不能当作“没有连接过账号”。
    throw error;
  }
}

async function closeWhenOpen(db: Promise<ConnectorsDb> | undefined): Promise<void> {
  await db?.then(
    (opened) => opened.close(),
    () => undefined,
  );
}

async function openDatabase(path: string, logger: ServiceLogger): Promise<ConnectorsDb> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // 先以 0600 建好空文件；SQLite 的 -wal 和 -shm 沿用主文件权限。
  await (await open(path, "a", 0o600)).close();
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    const result = await sqliteMigrations.migrate(db, CONNECTORS_MIGRATIONS, {
      database: "connectors",
      backupDirectories: [join(dirname(dirname(path)), "backup")],
    });
    if (result.backupSkipped)
      logger.warn(undefined, "connectors migration backup skipped", { applied: result.applied });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
