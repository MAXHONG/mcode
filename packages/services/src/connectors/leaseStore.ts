import type { ConnectorsDb } from "./database.js";

/**
 * 每个账号一行租约，保证同一个数据目录里只有一个进程在同步。holder 是进程启动时的随机 id：
 * 进程号会被重用，容器之间也互相看不见。换人时 epoch 加一，原来的持有者写入前核对就会发现。
 */
export interface LeaseRow {
  account_id: string;
  holder: string | null;
  epoch: number;
  renewed_at: number;
}

export interface LeaseHold {
  accountId: string;
  holder: string;
  epoch: number;
}

export const HELD_LEASE = `EXISTS (SELECT 1 FROM leases
  WHERE account_id = :accountId AND holder = :holder AND epoch = :epoch)`;

export function listLeases(db: ConnectorsDb): LeaseRow[] {
  return db.prepare("SELECT * FROM leases").all() as unknown as LeaseRow[];
}

/** 正在有效期内的持有者。系统时间被大幅调整后，两边差得太远的也算失效，否则会一直接不了手。 */
export function liveHolder(
  lease: LeaseRow | undefined,
  now: number,
  staleMs: number,
): string | null {
  return lease?.holder && Math.abs(now - lease.renewed_at) < staleMs ? lease.holder : null;
}

/** 现在有进程负责的账号。 */
export function liveAccounts(leases: readonly LeaseRow[], staleMs: number): ReadonlySet<string> {
  const now = Date.now();
  return new Set(
    leases.filter((lease) => liveHolder(lease, now, staleMs)).map((lease) => lease.account_id),
  );
}

/** 在写事务里调用。返回 null 表示别的进程正在负责。 */
export function acquireLease(
  db: ConnectorsDb,
  accountId: string,
  holder: string,
  staleMs: number,
): LeaseHold | null {
  // 拿到写锁之后才取时间：等锁期间别人可能刚更新过心跳。
  const now = Date.now();
  const lease = db.prepare("SELECT * FROM leases WHERE account_id = ?").get(accountId) as
    | LeaseRow
    | undefined;
  const live = liveHolder(lease, now, staleMs);
  if (live && live !== holder) return null;
  const { epoch } = db
    .prepare(
      `INSERT INTO leases (account_id, holder, epoch, renewed_at)
      VALUES (:accountId, :holder, 1, :now)
      ON CONFLICT (account_id) DO UPDATE SET
        holder = excluded.holder, epoch = epoch + 1, renewed_at = excluded.renewed_at
      RETURNING epoch`,
    )
    .get({ accountId, holder, now }) as { epoch: number };
  return { accountId, holder, epoch };
}

/** 返回 false 表示已经被接管：立即停下，不再请求也不再写入。 */
export function renewLease(db: ConnectorsDb, hold: LeaseHold): boolean {
  const renewed = db
    .prepare(
      `UPDATE leases SET renewed_at = :now
      WHERE account_id = :accountId AND holder = :holder AND epoch = :epoch`,
    )
    .run({ ...hold, now: Date.now() });
  return renewed.changes === 1;
}

export function releaseLease(db: ConnectorsDb, hold: LeaseHold): void {
  db.prepare(
    `UPDATE leases SET holder = NULL
    WHERE account_id = :accountId AND holder = :holder AND epoch = :epoch`,
  ).run({ ...hold });
}
