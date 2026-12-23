import { ConnectorError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { AccountRow } from "./accountStore.js";
import type { ConnectorDriver } from "./driver.js";
import { failureFields } from "./failure.js";
import type { MessageSink, MessagingAccount } from "./messages.js";
import { messagingAccounts } from "./messagingAccounts.js";

const REMOVAL_RETRY_MS = 5 * 60_000;

/** 收件箱在这里登记。没有登记时不收消息，也不请求任何消息接口。 */
export class InboxLink {
  private attached: MessageSink | null = null;
  private registered = false;
  private readonly removed = new Set<string>();
  /** 单调时钟：系统时间往回调不能让重试跟着停住。 */
  private removalRetryAt = 0;
  private seen = digest([]);

  constructor(
    private readonly drivers: ReadonlyMap<string, ConnectorDriver>,
    private readonly logger: ServiceLogger,
  ) {}

  get sink(): MessageSink | null {
    return this.attached;
  }

  attach(sink: MessageSink): () => void {
    if (this.registered) throw new ConnectorError("conflict");
    this.registered = true;
    this.attached = sink;
    return () => {
      this.attached = null;
    };
  }

  /**
   * 每次看库都来一遍，别的进程的操作也从这里知道。移除过的账号每个进程启动后都要说一次：
   * 上一次可能删到一半就退出了。
   */
  async tell(rows: readonly AccountRow[], live: ReadonlySet<string>): Promise<void> {
    const { attached: sink } = this;
    if (!sink) return;
    await this.tellRemoved(sink, rows);
    const seen = digest(messagingAccounts(this.drivers, rows, live, Date.now()));
    if (seen === this.seen) return;
    this.seen = seen;
    sink.accountsChanged();
  }

  private async tellRemoved(sink: MessageSink, rows: readonly AccountRow[]): Promise<void> {
    for (const { id, connector_id: connector, state } of rows) {
      if (state !== "removed") this.removed.delete(id);
      else if (!this.removed.has(id) && performance.now() >= this.removalRetryAt)
        try {
          await sink.removeAccount({ connector, accountId: id });
          this.removed.add(id);
        } catch (error) {
          this.removalRetryAt = performance.now() + REMOVAL_RETRY_MS;
          this.logger.warn(undefined, "inbox account not removed", {
            account: id,
            ...failureFields(error),
          });
        }
    }
  }
}

/** 收取时间精确到分钟：有推送时几秒就收一次，不用每次都让收件箱重新读取。 */
function digest(accounts: readonly MessagingAccount[]): string {
  return JSON.stringify(
    accounts.map((account) => ({
      ...account,
      checkedAt: account.checkedAt && Math.floor(account.checkedAt / 60_000),
    })),
  );
}
