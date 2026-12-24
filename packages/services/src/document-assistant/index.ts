import { join } from "node:path";
import type { DocumentEditing } from "#src/connectors/editing.js";
import type { LibraryRuntime } from "#src/library/index.js";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import { getMcodeDataRootDir } from "#src/paths.js";
import { createAssistantService } from "./assistantService.js";
import { ChangeNotifier } from "./changeNotifier.js";
import { Cleaner } from "./cleanup.js";
import type { IDocumentAssistantService } from "./contract.js";
import { AssistantDatabase } from "./database.js";
import type { IAssistantDocumentsService } from "./documentsContract.js";
import { createDocumentsService } from "./documentsService.js";
import { HistoryActions } from "./historyActions.js";
import { PageLookup } from "./pageLookup.js";
import type { AssistantParts } from "./parts.js";
import { ShownRows } from "./shownRows.js";
import { TaskActions } from "./taskActions.js";
import { TaskRunner } from "./taskRunner.js";
import { type AssistantTimings, DEFAULT_TIMINGS } from "./timings.js";

export interface DocumentAssistantDependencies {
  editing: DocumentEditing;
  library: Pick<LibraryRuntime, "catalog" | "gateway" | "remoteIndex">;
  broadcast(channel: string): void;
  /** 默认 `{dataBaseDir}/.mcode/document-assistant`；用户可以更换数据目录，因此每次用到时再求值。 */
  dataDir?: string;
  logger?: ServiceLogger;
  /** 只给测试缩短等待。 */
  timings?: Partial<AssistantTimings>;
}

export interface DocumentAssistantRuntime {
  service: IDocumentAssistantService;
  documents: IAssistantDocumentsService;
  /** 不再发出新的，等手上这一次平台请求有结果。要在连接器和资料库之前关。 */
  disposeAllAndWait(): Promise<void>;
}

/** 装配公司文档助手。在连接器、资料库之后创建；这里不读写磁盘，没有用过的人不会有任何痕迹。 */
export function createDocumentAssistant(
  deps: DocumentAssistantDependencies,
): DocumentAssistantRuntime {
  const logger = deps.logger ?? createServiceLogger("document-assistant");
  const dataDir = () => deps.dataDir ?? join(getMcodeDataRootDir(), "document-assistant");
  const { catalog, gateway, remoteIndex } = deps.library;
  const parts: AssistantParts = {
    database: new AssistantDatabase(dataDir, logger, () => cleaner.start()),
    editing: deps.editing,
    catalog,
    gateway,
    remoteIndex,
    shownRows: new ShownRows(),
    notifier: new ChangeNotifier(deps.broadcast, logger),
    logger,
    timings: { ...DEFAULT_TIMINGS, ...deps.timings },
  };
  const runner = new TaskRunner(parts);
  const cleaner = new Cleaner(parts, runner);
  const actions = new TaskActions(parts, runner);
  const history = new HistoryActions(parts, runner, actions);
  return {
    service: createAssistantService(parts, runner, actions, history),
    documents: createDocumentsService(parts, new PageLookup(parts)),
    async disposeAllAndWait() {
      await runner.disposeAllAndWait();
      await cleaner.close();
      parts.notifier.close();
      await parts.database.close();
    },
  };
}
