import { homedir } from "node:os";
import { MCODE_PLUGINS_MARKETPLACE_ID } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IPluginManagementService } from "#src/plugins/pluginManagement.js";
import { failureFields } from "./failure.js";
import type { PluginInventory } from "./inventory.js";

export interface ConnectorPluginsTimings {
  /** 多久重新读一遍。 */
  refreshMs: number;
  /** 有连接器可以运行时，多久看一眼相关的文件有没有动过。 */
  watchMs: number;
  /** 读失败后依次等多久再试，之后按 refreshMs。 */
  retryMs: readonly number[];
  /** Mcode 市场的停用名单多久更新一次，更新失败后多久再试。 */
  revocationsMs: number;
  revocationsRetryMs: number;
}

export const DEFAULT_TIMINGS: ConnectorPluginsTimings = {
  refreshMs: 60_000,
  watchMs: 2_000,
  retryMs: [2_000, 5_000, 15_000, 30_000],
  revocationsMs: 12 * 60 * 60_000,
  revocationsRetryMs: 60 * 60_000,
};

/**
 * 插件管理的事件只在操作它的那个窗口里有。别的窗口、网页版和终端里的改动，靠这里定时发现。
 * 没有连接器可以运行时每分钟才读几个小文件，不启动 CLI。
 */
export class InventoryWatcher {
  private timer: NodeJS.Timeout | null = null;
  private refreshAt = 0;
  private failures = 0;
  private revocationsTriedAt = Number.NEGATIVE_INFINITY;
  private closed = false;
  private readonly detach: () => void;

  constructor(
    private readonly inventory: PluginInventory,
    private readonly pluginManagement: Pick<IPluginManagementService, "updatePluginMarketplace">,
    private readonly timings: ConnectorPluginsTimings,
    private readonly logger: ServiceLogger,
  ) {
    // 刚允许的连接器马上开始盯着，不等下一分钟。
    this.detach = inventory.onChange(() => this.schedule());
    this.schedule();
  }

  close(): void {
    this.closed = true;
    this.detach();
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.max(0, this.refreshAt - performance.now());
    this.timer = setTimeout(
      () => void this.tick(),
      this.inventory.active ? Math.min(wait, this.timings.watchMs) : wait,
    );
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    try {
      if (performance.now() >= this.refreshAt || (await this.inventory.touched())) {
        await this.inventory.refresh();
        this.failures = 0;
        this.refreshAt = performance.now() + this.timings.refreshMs;
      }
    } catch (error) {
      const wait = this.timings.retryMs[this.failures] ?? this.timings.refreshMs;
      this.failures += 1;
      this.refreshAt = performance.now() + wait;
      this.logger.warn(undefined, "connector plugins not read, retrying", {
        failures: this.failures,
        waitMs: wait,
        ...failureFields(error),
      });
    }
    this.schedule();
    await this.updateRevocations();
  }

  /** 用户不打开插件商店时，也要能及时知道哪些版本要停用。只有用着这个市场的连接器时才联网。 */
  private async updateRevocations(): Promise<void> {
    const refreshedAt = this.inventory.revocationsRefreshedAt;
    if (this.closed || refreshedAt === null) return;
    if (Date.now() - refreshedAt < this.timings.revocationsMs) return;
    if (performance.now() - this.revocationsTriedAt < this.timings.revocationsRetryMs) return;
    this.revocationsTriedAt = performance.now();
    try {
      await this.pluginManagement.updatePluginMarketplace({
        workspacePath: homedir(),
        marketplace: MCODE_PLUGINS_MARKETPLACE_ID,
        telemetry: { trigger: "automatic" },
      });
    } catch (error) {
      this.logger.warn(undefined, "connector plugin revocations not updated", failureFields(error));
    }
  }
}
