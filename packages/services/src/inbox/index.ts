import { join } from "node:path";
import type { ConnectorMessaging } from "#src/connectors/messages.js";
import type { LibraryLookup } from "#src/library-answers/contract.js";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IMcodeAgentService } from "#src/mcode-agent/mcodeAgent.js";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import { getMcodeDataRootDir } from "#src/paths.js";
import { AgentChats } from "./agentChats.js";
import type { IInboxAgentsService } from "./agentsContract.js";
import { InboxAssistant } from "./assistant.js";
import { AutoReplies } from "./autoReplies.js";
import { ChangeNotifier } from "./changeNotifier.js";
import type { IInboxService } from "./contract.js";
import { InboxDatabase } from "./database.js";
import { failureFields } from "./failure.js";
import type { InboxHooks } from "./hooks.js";
import { createInboxService } from "./inboxService.js";
import { JsonReader } from "./jsonColumns.js";
import { createMessageSink } from "./messageSink.js";
import { RemoteMessages } from "./remoteMessages.js";
import { RetentionCleaner } from "./retention.js";
import { MessageSender } from "./sender.js";
import type { IInboxSettingsService } from "./settingsContract.js";
import { createSettingsService } from "./settingsService.js";
import { DEFAULT_TIMINGS, type InboxTimings } from "./timings.js";

export interface InboxDependencies {
  messaging: ConnectorMessaging;
  agent: Pick<IMcodeAgentService, "generateWorkspaceText">;
  models: Pick<IModelSelectionService, "getView">;
  /** 起草时查公司资料；没有资料库时为 null。 */
  lookup: LibraryLookup | null;
  broadcast(channel: string): void;
  /** 默认 `{dataBaseDir}/.mcode/inbox`；用户可以更换数据目录，因此每次用到时再求值。 */
  dataDir?: string;
  logger?: ServiceLogger;
  /** 只给测试缩短等待。 */
  timings?: Partial<InboxTimings>;
}

export interface InboxRuntime {
  service: IInboxService;
  settings: IInboxSettingsService;
  agents: IInboxAgentsService;
  /** 接着做上次没做完的。不等待：没有收过消息时什么都不做。 */
  start(): void;
  /** 等正在发送的写下结果，停止整理，关闭数据库。连接器要先停止收取。 */
  disposeAllAndWait(): Promise<void>;
}

/**
 * 装配收件箱，并登记到连接器上；要在连接器开始收取之前创建。
 * 这里不读写磁盘：没有授权过消息的用户不会有任何痕迹。
 */
export function createInbox(deps: InboxDependencies): InboxRuntime {
  const { messaging } = deps;
  const logger = deps.logger ?? createServiceLogger("inbox");
  const dataDir = () => deps.dataDir ?? join(getMcodeDataRootDir(), "inbox");
  const notifier = new ChangeNotifier(deps.broadcast, logger);
  const json = new JsonReader(logger);
  const database = new InboxDatabase(dataDir, logger, () => {
    cleaner.start();
    sender.recover().catch((error: unknown) => {
      logger.warn(undefined, "inbox sends not recovered", failureFields(error));
    });
    hooks.jobsQueued();
  });

  const hooks: InboxHooks = {
    itemChanged: (db, itemId, now) => assistant.itemChanged(db, itemId, now),
    settingsChanged(db, before, after, now) {
      assistant.settingsChanged(db, before, after, now);
      agentChats.settingsChanged(db, before, after);
    },
    settingsSaved: (after) => assistant.settingsSaved(after),
    jobsQueued: () => assistant.wake(),
    messagesArrived: (account, messages) => autoReplies.messagesArrived(account, messages),
    rangeCompleted(account) {
      autoReplies.rangeCompleted(account);
      // 每日摘要要等消息收全了才写。
      assistant.wake();
    },
    accountsChanged() {
      autoReplies.accountsChanged();
      // 移除账号之后，正在整理它的要停下。
      assistant.wake();
    },
  };

  const timings = { ...DEFAULT_TIMINGS, ...deps.timings };
  const shared = { database, messaging, notifier, json, logger, timings };
  const remote = new RemoteMessages({ ...shared, hooks });
  const sender = new MessageSender({ ...shared, remote });
  const cleaner = new RetentionCleaner({ ...shared, onChanged: () => notifier.changed() });
  const autoReplies = new AutoReplies({ ...shared, sender, remote });
  const agentChats = new AgentChats({ ...shared, sender });
  const assistant = new InboxAssistant({
    ...shared,
    agent: deps.agent,
    models: deps.models,
    lookup: deps.lookup,
    remote,
    workspaceDir: () => join(dataDir(), "workspace"),
  });
  const detach = messaging.attach(createMessageSink({ ...shared, hooks }));

  return {
    service: createInboxService({ ...shared, remote, sender, hooks }),
    settings: createSettingsService({ ...shared, rules: autoReplies.service, cleaner, hooks }),
    agents: agentChats.service,
    start() {
      database
        .read(() => undefined, undefined)
        .catch((error: unknown) => {
          logger.warn(undefined, "inbox not opened", failureFields(error));
        });
    },
    async disposeAllAndWait() {
      detach();
      await Promise.all([
        assistant.close(),
        autoReplies.close(),
        agentChats.close(),
        sender.close(),
        remote.close(),
        cleaner.close(),
      ]);
      notifier.close();
      await database.close();
    },
  };
}
