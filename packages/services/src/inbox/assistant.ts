import type { InboxSettings } from "@mcode/shared";
import type { ConnectorMessaging } from "#src/connectors/messages.js";
import type { LibraryLookup } from "#src/library-answers/contract.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import { DailyDigests } from "./dailyDigests.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { DigestHandler } from "./digests.js";
import { DraftHandler } from "./drafting.js";
import { JobQueue } from "./jobQueue.js";
import { enqueue } from "./jobStore.js";
import type { JsonReader } from "./jsonColumns.js";
import { ModelClient, type ModelClientOptions } from "./modelClient.js";
import { applyQueueSettings } from "./queueSettings.js";
import type { RemoteMessages } from "./remoteMessages.js";
import { TriageHandler } from "./triage.js";

/** 人常常分几条说一件事，等他停一会儿再整理；一直在说的，最多等两分钟。 */
const TRIAGE_DELAY = { delayMs: 20_000, maxDelayMs: 2 * 60_000 };

interface AssistantDependencies extends ModelClientOptions {
  database: InboxDatabase;
  messaging: ConnectorMessaging;
  remote: RemoteMessages;
  lookup: LibraryLookup | null;
  notifier: ChangeNotifier;
  json: JsonReader;
  logger: ServiceLogger;
}

/** 收件箱里用到模型的部分：整理、起草、摘要，都经过同一个队列。没有指定模型时什么都不做。 */
export class InboxAssistant {
  private readonly model: ModelClient;
  private readonly queue: JobQueue;

  constructor(deps: AssistantDependencies) {
    const { database, notifier, logger } = deps;
    const model = new ModelClient(deps);
    const shared = { ...deps, model };
    this.model = model;
    this.queue = new JobQueue({
      database,
      model,
      handlers: {
        triage: new TriageHandler(shared),
        draft: new DraftHandler(shared),
        digest: new DigestHandler(shared),
      },
      dailyDigests: new DailyDigests(database),
      notifier,
      logger,
    });
  }

  itemChanged(db: InboxDb, itemId: string, now: number): void {
    enqueue(db, { kind: "triage", targetId: itemId, ...TRIAGE_DELAY }, now);
  }

  settingsChanged(db: InboxDb, before: InboxSettings, after: InboxSettings, now: number): void {
    applyQueueSettings(db, before, after, now);
  }

  /** 已经发给旧模型、还没有答完的请求马上停下。 */
  settingsSaved(after: InboxSettings): void {
    this.model.revoke(() => after.model);
  }

  wake(): void {
    this.queue.wake();
  }

  close(): Promise<void> {
    return this.queue.close();
  }
}
