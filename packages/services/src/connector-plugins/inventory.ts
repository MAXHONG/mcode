import { homedir } from "node:os";
import {
  ConnectorError,
  type ConnectorDescriptor,
  MCODE_PLUGINS_MARKETPLACE_ID,
  type McodePluginInfo,
} from "@mcode/shared";
import type { PluginRevocation } from "@mcode/shared/plugin-marketplace-signature";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IPluginManagementService } from "#src/plugins/pluginManagement.js";
import type { Approval, ApprovalStore } from "./approvals.js";
import { type CliPluginFiles, fileSignature, readCliPluginFiles } from "./cliPluginFiles.js";
import { failureFields } from "./failure.js";
import { PackageInspector } from "./inspection.js";
import { toApproval } from "./judgement.js";
import { readManifest } from "./packageFiles.js";
import type {
  FormerPluginConnector,
  PluginConnectorLaunch,
  PluginConnectorRuntime,
  PluginConnectorSource,
  PluginConnectorSourceEntry,
} from "./ports.js";
import {
  disabledItem,
  examinePlugin,
  type InventoryItem,
  pluginIdOf,
  type Subject,
} from "./subjects.js";

export interface InventoryDependencies {
  runtime: PluginConnectorRuntime;
  pluginManagement: Pick<IPluginManagementService, "listPlugins">;
  approvals: ApprovalStore;
  /** 还有账号的连接器，包括已经退出登录的。 */
  connectorsInUse(): Promise<ReadonlySet<string>>;
  /** 界面能看到的内容变了。 */
  onItemsChanged(): void;
  logger: ServiceLogger;
}

interface Published extends PluginConnectorSourceEntry {
  /** 相同就继续用原来的驱动，不通知。 */
  key: string;
}

/** 接下来要公布的一项。驱动等旧的停下之后才建立；launch 为 null 时不能运行。 */
type Planned = Omit<Published, "driver"> & { launch: PluginConnectorLaunch | null };

/** 要改的允许记录。只有记录还是判断时的那一份才改。 */
type ApprovalEdits = Map<string, { from: Approval; to: Approval }>;

/** “有哪些、允许了没有”的唯一所有者。 */
export class PluginInventory implements PluginConnectorSource {
  private listing: { stamp: string; plugins: readonly McodePluginInfo[] } = {
    stamp: "",
    plugins: [],
  };
  private subjects = new Map<string, Subject>();
  private published = new Map<string, Published>();
  private unlisted: ReadonlyMap<string, FormerPluginConnector> = new Map();
  private revocations: readonly PluginRevocation[] = [];
  private watched: { paths: readonly string[]; signature: string } = { paths: [], signature: "" };
  private readonly inspector = new PackageInspector();
  private readonly listeners = new Set<(connectorIds: readonly string[]) => void>();
  private readonly stopping = new Set<Promise<void>>();
  private reading: Promise<void> = Promise.resolve();
  private next: Promise<void> | null = null;
  /** 下一次读要重新算全部文件的摘要，不看大小和时间。 */
  private rehash = false;
  private closed = false;

  /** 还没有成功读过时为 null。 */
  items: readonly InventoryItem[] | null = null;
  /** 有来自 Mcode 市场的连接器在用时，停用名单上次更新的时间；没有时为 null。 */
  revocationsRefreshedAt: number | null = null;

  constructor(private readonly deps: InventoryDependencies) {}

  entries(): ReadonlyMap<string, PluginConnectorSourceEntry> {
    return this.published;
  }

  former(): ReadonlyMap<string, FormerPluginConnector> {
    return this.unlisted;
  }

  onChange(listener: (connectorIds: readonly string[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 正在读的那一次可能错过了刚发生的变化，因此再排一次；排队期间的调用都等同一次。 */
  refresh(): Promise<void> {
    this.next ??= this.reading.then(() => {
      this.next = null;
      const run = this.read();
      this.reading = run.catch(() => undefined);
      return run;
    });
    return this.next;
  }

  /** 有连接器可以运行。这时别的窗口、终端里的停用和卸载要尽快发现。 */
  get active(): boolean {
    return [...this.published.values()].some(({ driver }) => driver !== null);
  }

  /** 相关的文件在上次读过之后有没有动过。只看大小和时间，可以很频繁地调用。 */
  async touched(): Promise<boolean> {
    const { paths, signature } = this.watched;
    return (await fileSignature(paths)) !== signature;
  }

  async decide(id: string, digest: string, allow: boolean): Promise<void> {
    await this.refresh();
    const offer = this.subjects.get(id)?.offer;
    if (!offer)
      throw new ConnectorError(
        this.items?.some((item) => item.id === id) ? "conflict" : "not-found",
      );
    if (offer.digest !== digest) throw new ConnectorError("conflict");
    const approval = toApproval(offer, allow ? "allowed" : "declined", Date.now());
    await this.deps.approvals.update((approvals) => {
      approvals.set(id, approval);
      return true;
    });
    this.deps.logger.info(undefined, "connector plugin decided", { connector: id, allow });
    await this.refresh();
    await Promise.all(this.stopping);
  }

  async dispose(): Promise<void> {
    this.closed = true;
    this.listeners.clear();
    await Promise.all(this.stopping);
  }

  private async read(): Promise<void> {
    if (this.closed) return;
    // 不能在 verify 里直接清：正在读的那一次会把清之前算好的又放回去。
    if (this.rehash) this.inspector.forget();
    this.rehash = false;
    // 先记下文件的样子再读：读的过程中又变了，下一次还能发现。
    const signature = await fileSignature(this.watched.paths);
    const files = await readCliPluginFiles();
    this.watched = { paths: [...files.paths, this.deps.approvals.path()], signature };
    this.revocations = files.revocations ?? this.revocations;
    if (files.stamp !== this.listing.stamp) {
      const remaining = this.listing.plugins.filter(({ id }) => !files.isOff(id));
      // CLI 可能要好几秒才启动，文件里已经写明停用或卸载的先停下。
      if (remaining.length < this.listing.plugins.length) await this.settle(remaining, files);
      const plugins = files.declaresConnectors ? await this.listPlugins() : [];
      this.listing = { stamp: files.stamp, plugins };
    }
    await this.settle(
      this.listing.plugins.filter(({ id }) => !files.isOff(id)),
      files,
    );
  }

  /** 用户自己启用的、声明了连接器的插件。项目文件夹带来的一律不算。 */
  private async listPlugins(): Promise<McodePluginInfo[]> {
    const { plugins } = await this.deps.pluginManagement.listPlugins({
      workspacePath: homedir(),
      configScope: "user",
    });
    const usable = plugins.filter(
      (plugin) =>
        plugin.enabled &&
        plugin.enabledSource !== "workspace" &&
        plugin.rootSource !== "workspace" &&
        plugin.workspaceTrust === undefined &&
        plugin.packageStatus !== "missing",
    );
    const declaring = await Promise.all(
      usable.map(async ({ rootPath }) => {
        const manifest = (await readManifest(rootPath)) as
          | { connectors?: unknown }
          | null
          | undefined;
        return manifest?.connectors !== undefined;
      }),
    );
    return usable.filter((_plugin, index) => declaring[index]);
  }

  /** 按现在的插件和允许记录算出每个连接器的状态，再公布。 */
  private async settle(plugins: readonly McodePluginInfo[], files: CliPluginFiles): Promise<void> {
    const approvals = await this.deps.approvals.read();
    const subjects = new Map<string, Subject>();
    const edits: ApprovalEdits = new Map();
    for (const plugin of plugins) {
      const inspection = await this.inspector.inspect(plugin);
      const origin = files.originOf(plugin.marketplace);
      const { location, marketSigned } = files;
      const { revocations } = this;
      const context = { origin, location, marketSigned, approvals, revocations };
      for (const subject of examinePlugin(plugin, inspection, context)) {
        const { id } = subject.item;
        subjects.set(id, subject);
        const from = approvals.get(id);
        if (from && subject.amended) edits.set(id, { from, to: subject.amended });
      }
    }

    const missing = [...approvals].filter(([id]) => !subjects.has(id));
    const idle = missing.length > 0 || [...subjects.values()].some(({ launch }) => !launch);
    const inUse = idle ? await this.connectorsInUse() : () => false;
    const items = [...subjects.values()].map(({ item }) => item);
    const next = new Map<string, Planned>();
    for (const [id, subject] of subjects) {
      const planned = this.plan(id, subject, approvals.get(id), inUse);
      if (planned) next.set(id, planned);
    }
    const isInstalled = (id: string, approval: Approval) =>
      approval.location !== files.location || files.isInstalled(pluginIdOf(id));
    for (const [id, approval] of missing) {
      const installed = isInstalled(id, approval);
      if (inUse(id)) {
        items.push(disabledItem(id, approval, installed));
        next.set(id, unavailable(approval.descriptor, installed));
      }
      if (!installed && approval.decision !== "uninstalled")
        edits.set(id, { from: approval, to: { ...approval, decision: "uninstalled" } });
    }
    const former = new Map<string, FormerPluginConnector>();
    for (const [id, approval] of approvals)
      if (!next.has(id))
        former.set(id, {
          title: approval.descriptor.title,
          installed: subjects.has(id) || isInstalled(id, approval),
        });

    if (this.closed) return;
    this.subjects = subjects;
    const fromMcodeMarket = [...subjects.values()].some(
      ({ item, launch }) => launch && item.marketplace === MCODE_PLUGINS_MARKETPLACE_ID,
    );
    this.revocationsRefreshedAt = fromMcodeMarket ? files.marketRefreshedAt : null;
    this.publish(items, next, former);
    await this.saveEdits(edits);
  }

  private plan(
    id: string,
    { item, offer, launch }: Subject,
    approval: Approval | undefined,
    inUse: (id: string) => boolean,
  ): Planned | null {
    if (!offer || !launch) {
      const descriptor = item.descriptor ?? approval?.descriptor;
      return descriptor && inUse(id) ? unavailable(descriptor, true) : null;
    }
    const { descriptor, digest } = offer;
    const verify = () => this.verify(id, digest);
    return {
      descriptor,
      installed: true,
      key: JSON.stringify([digest, launch]),
      launch: { descriptor, ...launch, verify },
    };
  }

  /** 每次启动进程之前：重新读全部内容，确认还是用户允许的那一份。 */
  private async verify(id: string, digest: string): Promise<void> {
    this.rehash = true;
    try {
      await this.refresh();
    } catch (error) {
      this.deps.logger.warn(undefined, "connector plugin not verified", {
        connector: id,
        ...failureFields(error),
      });
      throw new ConnectorError("busy");
    }
    const subject = this.subjects.get(id);
    if (this.closed || !subject?.launch || subject.item.digest !== digest)
      throw new ConnectorError("connector-disabled");
  }

  private publish(
    items: InventoryItem[],
    next: Map<string, Planned>,
    former: ReadonlyMap<string, FormerPluginConnector>,
  ): void {
    const previous = this.published;
    const changed = [...new Set([...previous.keys(), ...next.keys()])].filter(
      (id) => previous.get(id)?.key !== next.get(id)?.key,
    );
    items.sort((left, right) => (left.id < right.id ? -1 : 1));
    const visible =
      JSON.stringify([items, ...former]) !== JSON.stringify([this.items ?? [], ...this.unlisted]);
    // 先停旧的再建新的：stop 停掉的是这个连接器已有的全部驱动，停过的不能再用。
    for (const id of changed)
      if (previous.get(id)?.driver) this.stop(id, next.get(id)?.launch ? "replaced" : "disabled");
    this.published = new Map(
      [...next].map(([id, { launch, ...entry }]) => {
        const current = previous.get(id);
        if (current?.key === entry.key) return [id, current];
        return [id, { ...entry, driver: launch && this.deps.runtime.createDriver(launch) }];
      }),
    );
    this.items = items;
    this.unlisted = former;
    if (changed.length > 0) {
      this.deps.logger.info(undefined, "connector plugins changed", { connectors: changed.length });
      for (const listener of this.listeners) this.notify(listener, changed);
    }
    if (visible || changed.length > 0) this.deps.onItemsChanged();
  }

  private stop(id: string, reason: "disabled" | "replaced"): void {
    const run = this.deps.runtime
      .stop(id, reason)
      .catch((error: unknown) =>
        this.deps.logger.error(undefined, "connector plugin not stopped", {
          connector: id,
          ...failureFields(error),
        }),
      )
      .finally(() => this.stopping.delete(run));
    this.stopping.add(run);
  }

  private notify(listener: (ids: readonly string[]) => void, changed: readonly string[]): void {
    try {
      listener(changed);
    } catch (error) {
      this.deps.logger.error(undefined, "connector plugin listener failed", failureFields(error));
    }
  }

  /** 查不到时当作还有账号：宁可多显示一项，也不能误删允许记录。 */
  private async connectorsInUse(): Promise<(id: string) => boolean> {
    try {
      const ids = await this.deps.connectorsInUse();
      return (id) => ids.has(id);
    } catch (error) {
      this.deps.logger.warn(undefined, "connector accounts unavailable", failureFields(error));
      return () => true;
    }
  }

  private async saveEdits(edits: ApprovalEdits): Promise<void> {
    if (edits.size === 0) return;
    try {
      await this.deps.approvals.update((approvals) => {
        let changed = false;
        for (const [id, { from, to }] of edits) {
          // 别的进程刚写过新的决定，不能覆盖。
          if (JSON.stringify(approvals.get(id)) !== JSON.stringify(from)) continue;
          approvals.set(id, to);
          changed = true;
        }
        return changed;
      });
    } catch (error) {
      // 状态已经公布，记录下次重读时还会再试。
      this.deps.logger.warn(
        undefined,
        "connector plugin approvals not saved",
        failureFields(error),
      );
    }
  }
}

function unavailable(descriptor: ConnectorDescriptor, installed: boolean): Planned {
  const key = JSON.stringify(["unavailable", installed, descriptor]);
  return { descriptor, installed, key, launch: null };
}
