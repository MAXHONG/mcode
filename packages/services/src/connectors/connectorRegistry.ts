import { setTimeout as delay } from "node:timers/promises";
import type { ConnectorDescriptor, ConnectorText } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { ConnectorDriver } from "./driver.js";
import { failureFields } from "./failure.js";

/** 运行中会变化的连接器，例如插件带来的。由装配方提供，核心不关心它从哪里来。 */
export interface ConnectorSource {
  entries(): ReadonlyMap<string, ConnectorSourceEntry>;
  /** entries 里已经没有、但还记得名字的：资料库里可能留着它的文档。 */
  former(): ReadonlyMap<string, { title: ConnectorText; installed: boolean }>;
  /** 哪些连接器变了；entries 已经是新的。 */
  onChange(listener: (connectorIds: readonly string[]) => void): () => void;
  refresh(): Promise<void>;
}

export interface ConnectorSourceEntry {
  descriptor: ConnectorDescriptor;
  /** null 表示账号还在，但现在不能用。 */
  driver: ConnectorDriver | null;
  /** false 表示已经卸载：要删掉它的登录信息。停用的仍是 true。 */
  installed: boolean;
}

/** 刚启动时最多等这么久：来源读得慢，不能让内置连接器的账号也显示不出来。 */
const LOADING_MS = 3_000;

/**
 * 现在有哪些连接器。内置的一直在，来源里的会随时增减。drivers 和 descriptors 是同一份会变的表，
 * 用到时再查，不要留副本。
 */
export class ConnectorRegistry {
  /** 能用的。 */
  readonly drivers: ReadonlyMap<string, ConnectorDriver>;
  /** 还认得的，包括停用了的。 */
  readonly descriptors: ReadonlyMap<string, ConnectorDescriptor>;
  private readonly usable = new Map<string, ConnectorDriver>();
  private readonly known = new Map<string, ConnectorDescriptor>();
  private readonly builtIn: ReadonlySet<string>;
  private uninstalled: ReadonlySet<string> = new Set();
  private loading: Promise<void> | null = null;
  private loaded: boolean;

  constructor(
    builtIn: readonly ConnectorDriver[],
    private readonly source: ConnectorSource | undefined,
    private readonly logger: ServiceLogger,
  ) {
    this.drivers = this.usable;
    this.descriptors = this.known;
    this.builtIn = new Set(builtIn.map(({ descriptor }) => descriptor.id));
    for (const driver of builtIn) {
      this.usable.set(driver.descriptor.id, driver);
      this.known.set(driver.descriptor.id, driver.descriptor);
    }
    this.loaded = !source;
    this.reload();
  }

  /** 见 ConnectorsOverview.former。 */
  former(): Array<{ id: string; title: ConnectorText; installed: boolean }> {
    return [...(this.source?.former() ?? [])]
      .filter(([id]) => !this.known.has(id))
      .map(([id, { title, installed }]) => ({ id, title, installed }));
  }

  /** 返回取消订阅的函数。 */
  subscribe(listener: (connectorIds: readonly string[]) => void): () => void {
    const unsubscribe = this.source?.onChange((ids) => {
      this.reload();
      listener(ids.filter((id) => !this.builtIn.has(id)));
    });
    return () => unsubscribe?.();
  }

  /** 读第一遍。读不成时来源自己会再试，成了会通知。 */
  load(): Promise<void> {
    this.loading ??= (this.source?.refresh() ?? Promise.resolve())
      .catch((error: unknown) =>
        this.logger.warn(undefined, "connector source not loaded", failureFields(error)),
      )
      .then(() => {
        this.loaded = true;
      });
    return this.loading;
  }

  /** 账号属于哪个连接器还不知道时，等来源读完第一遍再下结论。 */
  async settled(connectorId: string): Promise<void> {
    if (this.loaded || this.known.has(connectorId)) return;
    await Promise.race([this.load(), delay(LOADING_MS, undefined, { ref: false })]);
  }

  /** 确定现在用不了；还没读完第一遍时说不准。 */
  isDisabled(connectorId: string): boolean {
    return !this.usable.has(connectorId) && (this.loaded || this.known.has(connectorId));
  }

  isUninstalled(connectorId: string): boolean {
    return this.uninstalled.has(connectorId);
  }

  /**
   * 账号刚存好登录信息时用：连接器是不是在这期间卸载了。那时账号还不算登录，来源不知道有人在用，
   * 卸载以后就不再提起它，因此要让来源重新读一遍再看。
   */
  async isGone(connectorId: string): Promise<boolean> {
    if (!this.source || this.builtIn.has(connectorId)) return false;
    await this.source
      .refresh()
      .catch((error: unknown) =>
        this.logger.warn(undefined, "connector source not refreshed", failureFields(error)),
      );
    return this.isUninstalled(connectorId) || !this.known.has(connectorId);
  }

  private reload(): void {
    if (!this.source) return;
    // 内置连接器的 id 不能被顶替。
    const entries = [...this.source.entries()].filter(([id]) => !this.builtIn.has(id));
    for (const id of this.known.keys())
      if (!this.builtIn.has(id)) {
        this.known.delete(id);
        this.usable.delete(id);
      }
    for (const [id, { descriptor, driver }] of entries) {
      this.known.set(id, driver?.descriptor ?? descriptor);
      if (driver) this.usable.set(id, driver);
    }
    this.uninstalled = new Set(entries.flatMap(([id, { installed }]) => (installed ? [] : [id])));
  }
}
