import { join } from "node:path";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemote } from "#src/library/remote.js";
import { getMcodeDataRootDir } from "#src/paths.js";
import { AccountDirectories } from "./accountDirectories.js";
import { AccountLogins } from "./accountLogins.js";
import { AccountSessions } from "./accountSessions.js";
import { listConnectorsInUse } from "./accountStore.js";
import { ChangeNotifier } from "./changeNotifier.js";
import { ConnectorRegistry, type ConnectorSource } from "./connectorRegistry.js";
import { createConnectorsService } from "./connectorsService.js";
import type { IConnectorsService } from "./contract.js";
import { type ConnectorCredentials, CredentialVault } from "./credentialVault.js";
import { ConnectorsDatabase } from "./database.js";
import type { ConnectorDriver } from "./driver.js";
import { createDocumentEditing } from "./documentEditing.js";
import type { DocumentEditing } from "./editing.js";
import { failureFields } from "./failure.js";
import { InboxLink } from "./inboxLink.js";
import { createInitialSources } from "./initialSources.js";
import type { ConnectorMessaging } from "./messages.js";
import { createConnectorMessaging } from "./messaging.js";
import { createRemoteReader } from "./remoteReader.js";
import { signOutAccount } from "./signOut.js";
import { SyncCoordinator } from "./syncCoordinator.js";
import { type ConnectorsTimings, DEFAULT_TIMINGS } from "./timings.js";
import { UsageMeter } from "./usageMeter.js";

export type { ConnectorSource, ConnectorSourceEntry } from "./connectorRegistry.js";
export { withCoreNotices } from "./coreNotices.js";

export interface ConnectorsDependencies {
  /** 内置的，一直在。 */
  drivers: readonly ConnectorDriver[];
  /** 会随时增减的，例如插件带来的。归装配方所有，这里不关闭它。 */
  source?: ConnectorSource;
  library: LibraryRemote;
  /** Host 内部的凭据服务；注册给界面的那一份读不到连接凭证。 */
  credentials: ConnectorCredentials;
  /** 走设置里的代理和证书。 */
  fetch: typeof fetch;
  /** 启动官方命令行工具时要带的代理和证书环境变量，每次启动前重新取；不传表示没有设置。 */
  proxyEnvironment?(): Promise<Record<string, string>>;
  appVersion: string;
  broadcast(channel: string): void;
  /** 默认 `{dataBaseDir}/.mcode/connectors`；用户可以更换数据目录，因此每次用到时再求值。 */
  dataDir?: string;
  logger?: ServiceLogger;
  /** 只给测试缩短等待。 */
  timings?: Partial<ConnectorsTimings>;
}

export interface ConnectorsRuntime {
  service: IConnectorsService;
  /** 给收件箱用。要收消息就在 start 之前 attach。 */
  messaging: ConnectorMessaging;
  /** 还有账号的连接器，包括已经退出登录的，不包括移除了的。 */
  connectorsInUse(): Promise<ReadonlySet<string>>;
  /** 给公司文档助手用。 */
  editing: DocumentEditing;
  /** 开始后台同步。不等待：没有连接过账号时什么都不做。 */
  start(): void;
  /** 停止登录和同步，交还租约，关闭数据库。 */
  disposeAllAndWait(): Promise<void>;
}

/** 装配连接器。这里不读写磁盘、不联网：没有连接过账号的用户不会有任何痕迹。 */
export function createConnectors(deps: ConnectorsDependencies): ConnectorsRuntime {
  const logger = deps.logger ?? createServiceLogger("connectors");
  const timings = { ...DEFAULT_TIMINGS, ...deps.timings };
  const { library } = deps;
  const dataDir = () => deps.dataDir ?? join(getMcodeDataRootDir(), "connectors");
  const registry = new ConnectorRegistry(deps.drivers, deps.source, logger);
  const context = {
    fetch: deps.fetch,
    now: Date.now,
    appVersion: deps.appVersion,
    proxyEnvironment: async () => (await deps.proxyEnvironment?.()) ?? {},
  };
  const notifier = new ChangeNotifier(deps.broadcast, logger);
  const onChanged = () => notifier.changed();

  const database = new ConnectorsDatabase(dataDir, logger, () => coordinator.begin());
  const vault = new CredentialVault(
    deps.credentials,
    (accountId) => join(dataDir(), "locks", accountId),
    logger,
  );
  const usage = new UsageMeter(database, logger);
  const directories = new AccountDirectories(dataDir, logger);
  const inbox = new InboxLink(registry, logger);
  const shared = {
    registry,
    database,
    library,
    vault,
    usage,
    directories,
    inbox,
    logger,
    timings,
    onChanged,
  };
  // 资料库暂时写不了时，那些文档还会按自己的间隔再试。
  const retryDenied = (account: { connector: string; accountId: string }) =>
    library
      .retryDenied(account)
      .catch((error: unknown) =>
        logger.warn(undefined, "connector denied documents not retried", failureFields(error)),
      );
  const sessions = new AccountSessions({ ...shared, context, onDocumentsRestored: retryDenied });
  const coordinator: SyncCoordinator = new SyncCoordinator({ ...shared, sessions });
  const logins = new AccountLogins({
    ...shared,
    sessions,
    context,
    stepMs: timings.loginStepMs,
    minuteMs: timings.minuteMs,
    chooseSources: createInitialSources({
      ...shared,
      sessions,
      onAdded: () => coordinator.wake(),
    }),
    signOut: (row) => signOutAccount({ ...shared, sessions, coordinator }, row),
    onSignedIn: async (account) => {
      await retryDenied(account);
      coordinator.wake();
    },
  });
  // 停用以后也留着：那时读文档会报“连接器已停用”。
  const readers = new Map<string, () => void>();
  const bindReaders = () => {
    for (const [id, { capabilities }] of registry.descriptors)
      if (capabilities.documents && !readers.has(id))
        readers.set(id, library.bindReader(id, createRemoteReader(id, { ...shared, sessions })));
  };
  bindReaders();
  const unsubscribe = registry.subscribe((connectorIds) => {
    bindReaders();
    coordinator.connectorsChanged(connectorIds);
    onChanged();
  });

  return {
    service: createConnectorsService({ ...shared, sessions, logins, coordinator }),
    messaging: createConnectorMessaging({ ...shared, sessions, wake: () => coordinator.wake() }),
    editing: createDocumentEditing({ ...shared, sessions }),
    connectorsInUse: async () => new Set(await database.read(listConnectorsInUse, [])),
    start() {
      coordinator.start();
      // 从来没有插件时，读到的是空的；读完之前不对来历不明的账号下结论。读完不提前看库：启动的延迟
      // 是给所有账号的，读得慢时下一次看库也只差几秒。
      void registry.load();
    },
    async disposeAllAndWait() {
      unsubscribe();
      for (const release of readers.values()) release();
      const loginsClosed = logins.close();
      // 租约先交还，别的进程或重启后的自己才能马上接手。
      await coordinator.close();
      // 会话可能要等刷新中的令牌落盘，次数先写好。
      await usage.flush();
      await Promise.all([sessions.closeAll(), loginsClosed]);
      await usage.flush();
      notifier.close();
      await database.close();
    },
  };
}
