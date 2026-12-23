import { access, mkdir, open, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { StatementSync } from "node:sqlite";
import { InboxError } from "@mcode/shared";
import { sqliteMigrations } from "@mcode/shared/sqlite-migrations";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { failureFields } from "./failure.js";
import { INBOX_MIGRATIONS } from "./migrations.js";

// 打包工具会去掉静态 import 的 node: 前缀，而 node:sqlite 没有无前缀的名字。
const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
export type InboxDb = InstanceType<typeof DatabaseSync>;

const BUSY_TIMEOUT_MS = 5_000;
/** 分批写时每批之间歇这么久。 */
const BATCH_PAUSE_MS = 20;
/** 写完之后隔这么久清空预写日志；连着写的只清一次。 */
const FLUSH_DELAY_MS = 5_000;
/** 升级前的备份放在 backup 目录里，名字以这个开头。 */
const BACKUP_PREFIX = "inbox-";

const statements = new WeakMap<InboxDb, Map<string, StatementSync>>();

/**
 * 每条消息都要用到的固定语句，编译一次反复用：一次收几百条时，编译占去大半时间，会卡住整个进程。
 * 拼出来的、种类没有上限的 SQL 不要用它。
 */
export function statement(db: InboxDb, sql: string): StatementSync {
  let known = statements.get(db);
  if (!known) statements.set(db, (known = new Map()));
  let prepared = known.get(sql);
  if (!prepared) known.set(sql, (prepared = db.prepare(sql)));
  return prepared;
}

interface Session {
  path: string;
  db: Promise<InboxDb>;
  /** 有写过、预写日志还没有清空。 */
  flushTimer: NodeJS.Timeout | null;
}

/**
 * inbox.sqlite 的唯一连接。没有授权过消息的用户没有这个文件：读写时发现它不存在就返回 absent，
 * 只有收到第一批内容或保存设置走 create 才会建。读写函数都是同步的，事务里不可能等待网络。
 */
export class InboxDatabase {
  private session: Session | null = null;
  private closed = false;

  constructor(
    private readonly dataDir: () => string,
    private readonly logger: ServiceLogger,
    /** 打开了一个库：可能是启动时已有，也可能刚建好，或用户换了数据目录。 */
    private readonly onOpened: () => void,
  ) {}

  async exists(): Promise<boolean> {
    return this.session?.path === this.path() || (await fileExists(this.path()));
  }

  async read<T>(run: (db: InboxDb) => T, absent: T): Promise<T> {
    return (await this.exists()) ? run(await this.connect().db) : absent;
  }

  async write<T>(run: (db: InboxDb) => T, absent: T): Promise<T> {
    return (await this.exists()) ? this.transact(run) : absent;
  }

  /**
   * 要写的很多时分成一批一批，直到 run 返回 false。每批之间歇一歇：别的进程等锁是隔一阵看一次，
   * 一批紧接一批的话它一直碰不到空档，等满时限就报忙。
   */
  async writeInBatches(run: (db: InboxDb) => boolean): Promise<void> {
    while (await this.write(run, false)) await delay(BATCH_PAUSE_MS);
  }

  create<T>(run: (db: InboxDb) => T): Promise<T> {
    return this.transact(run);
  }

  async close(): Promise<void> {
    this.closed = true;
    const { session } = this;
    this.session = null;
    await closeSession(session);
  }

  private path(): string {
    return join(this.dataDir(), "inbox.sqlite");
  }

  /** 先读后写的事务必须一开始就拿写锁，否则 WAL 下升级锁会直接报忙。 */
  private async transact<T>(run: (db: InboxDb) => T): Promise<T> {
    const session = this.connect();
    const db = await session.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run(db);
      db.exec("COMMIT");
      this.flushLater(session, db);
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * 撤回、删掉的正文在主库里会擦除，预写日志里却还留着写入时的那一份，普通的检查点也不擦。
   * 写过之后统一清一次，改内容、删内容的地方都不用自己记得。别的进程正在用时过一会儿再清。
   */
  private flushLater(session: Session, db: InboxDb): void {
    if (session !== this.session || session.flushTimer) return;
    session.flushTimer = setTimeout(() => {
      session.flushTimer = null;
      if (!flushLog(db)) this.flushLater(session, db);
    }, FLUSH_DELAY_MS);
    session.flushTimer.unref();
  }

  private connect(): Session {
    if (this.closed) throw new InboxError("internal");
    const path = this.path();
    if (this.session?.path === path) return this.session;
    const previous = this.session;
    const session: Session = { path, db: openDatabase(path, this.logger), flushTimer: null };
    this.session = session;
    session.db.then(
      (db) => {
        // 上次突然退出时可能还没有清空。
        this.flushLater(session, db);
        this.onOpened();
      },
      () => {
        // 打开失败不保留，下一次调用重新尝试。
        if (this.session === session) this.session = null;
      },
    );
    void closeSession(previous);
    return session;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    // 没有权限之类的问题不能当作“还没有收过消息”。
    throw error;
  }
}

/** 别的进程还开着这个库时，关闭不会清空预写日志，所以先清一次。 */
async function closeSession(session: Session | null): Promise<void> {
  await session?.db.then(
    (db) => {
      if (session.flushTimer) {
        clearTimeout(session.flushTimer);
        flushLog(db);
      }
      db.close();
    },
    () => undefined,
  );
}

/** 并回主库并清空预写日志。别的进程正在用时返回 false，不等它：这里是同步的，会卡住整个进程。 */
function flushLog(db: InboxDb): boolean {
  db.exec("PRAGMA busy_timeout = 0");
  try {
    const { busy } = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
    return busy === 0;
  } catch {
    // 磁盘满或暂时写不了：内容没有丢，下次再清。
    return false;
  } finally {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  }
}

async function openDatabase(path: string, logger: ServiceLogger): Promise<InboxDb> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // 先以 0600 建好空文件；SQLite 的 -wal 和 -shm 沿用主文件权限。
  await (await open(path, "a", 0o600)).close();
  const backups = join(dirname(dirname(path)), "backup");
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA journal_mode = WAL");
    // 先登记“正在发送”再交给平台：断电后这条记录必须还在，否则重启后会再发一遍。
    db.exec("PRAGMA synchronous = FULL");
    // 撤回、过期和移除账号之后，删掉的正文不能还留在文件的空闲页里。
    db.exec("PRAGMA secure_delete = ON");
    const result = await sqliteMigrations.migrate(db, INBOX_MIGRATIONS, {
      database: "inbox",
      backupDirectories: [backups],
      // 里面有消息正文，空间不够时也不写到别的磁盘上。
      fallbackBackupDirectories: async () => [],
    });
    if (result.backupSkipped)
      logger.warn(undefined, "inbox migration backup skipped", { applied: result.applied });
    await removeBackups(backups).catch((error: unknown) =>
      logger.warn(undefined, "inbox migration backup not removed", failureFields(error)),
    );
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * 升级前的备份是整张表的原文，撤回、过期和移除账号都清不到它。升级已经成功提交，用不着了。
 * 每次打开都看一眼：上次升级完可能没来得及删，或失败过几次才成功。
 */
async function removeBackups(directory: string): Promise<void> {
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names)
    if (name.startsWith(BACKUP_PREFIX))
      await rm(join(directory, name), { recursive: true, force: true });
}
