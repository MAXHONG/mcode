import { ConnectorError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { getAccount } from "./accountStore.js";
import type { ConnectorsDatabase } from "./database.js";
import { failureFields } from "./failure.js";
import { budgetIssue } from "./schedule.js";

const FLUSH_DELAY_MS = 2_000;

/** 每个账号每月用了多少次接口。请求很密，攒一会儿再写库；退出前写完。 */
export class UsageMeter {
  private pending = new Map<string, { accountId: string; month: string; calls: number }>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly database: ConnectorsDatabase,
    private readonly logger: ServiceLogger,
  ) {}

  count(accountId: string, calls = 1): void {
    this.add({ accountId, month: monthOf(Date.now()), calls });
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, FLUSH_DELAY_MS);
    this.timer.unref();
  }

  async usedThisMonth(accountId: string): Promise<number> {
    const month = monthOf(Date.now());
    const stored = await this.database.read(
      (db) =>
        db
          .prepare("SELECT calls FROM usage WHERE account_id = ? AND month = ?")
          .get(accountId, month) as { calls: number } | undefined,
      undefined,
    );
    return (stored?.calls ?? 0) + (this.pending.get(`${accountId} ${month}`)?.calls ?? 0);
  }

  /**
   * 用户给后台设的上限用完时抛 quota-exceeded，到下个月恢复。每次都重新读上限：一次同步要
   * 好几分钟，用户可能就是看到快到上限才去调的。
   */
  async assertWithinBudget(accountId: string): Promise<void> {
    const row = await this.database.read((db) => getAccount(db, accountId), null);
    const issue = row && budgetIssue(row, await this.usedThisMonth(accountId), Date.now());
    if (issue) throw new ConnectorError(issue.code, issue);
  }

  /** 不抛错：少记几次不影响同步。写不进去的留着下次再写。 */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const batch = this.pending;
    if (batch.size === 0) return;
    this.pending = new Map();
    try {
      await this.database.write((db) => {
        const add = db.prepare(
          `INSERT INTO usage (account_id, month, calls) VALUES (:accountId, :month, :calls)
          ON CONFLICT (account_id, month) DO UPDATE SET calls = calls + excluded.calls`,
        );
        for (const entry of batch.values()) add.run({ ...entry });
      }, undefined);
    } catch (error) {
      for (const entry of batch.values()) this.add(entry);
      this.logger.warn(undefined, "connector usage not saved", failureFields(error));
    }
  }

  private add(entry: { accountId: string; month: string; calls: number }): void {
    const key = `${entry.accountId} ${entry.month}`;
    const calls = (this.pending.get(key)?.calls ?? 0) + entry.calls;
    this.pending.set(key, { ...entry, calls });
  }
}

/** 平台按自然月清零，按本机时区算月份。 */
function monthOf(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}
