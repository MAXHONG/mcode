import { join } from "node:path";
import type { LibraryParser } from "#src/library-parse/contract.js";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IMcodeAgentService } from "#src/mcode-agent/mcodeAgent.js";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import { getMcodeDataRootDir } from "#src/paths.js";
import type { LibraryCatalog, LibraryModelGateway, LibraryRemoteIndex } from "./catalog.js";
import { ChangeNotifier } from "./changeNotifier.js";
import type { ILibraryService } from "./contract.js";
import { LibraryDatabase } from "./database.js";
import { createDocumentReader } from "./documentReader.js";
import { createLibraryCatalog } from "./libraryCatalog.js";
import { createLibraryService } from "./libraryService.js";
import { createLibraryModelGateway } from "./modelGateway.js";
import { OriginalReader } from "./originalReader.js";
import { ReaderQueue } from "./readerQueue.js";
import type { LibraryRemote } from "./remote.js";
import { createLibraryRemoteIndex } from "./remoteIndex.js";
import { RemoteOriginals } from "./remoteOriginals.js";
import { repairRolledBack } from "./remoteStore.js";
import { createLibraryRemote } from "./remoteSync.js";
import { readSettings } from "./settingsStore.js";
import { SourceMonitor } from "./sourceMonitor.js";
import { LibraryUploads } from "./uploads.js";

export type * from "./catalog.js";

export interface LibraryDependencies {
  agent: Pick<IMcodeAgentService, "generateWorkspaceText">;
  models: Pick<IModelSelectionService, "getView">;
  parser: LibraryParser;
  /** 默认 `{dataBaseDir}/.mcode/library`；用户可以更换数据目录，因此每次用到时再求值。 */
  dataDir?: string;
  broadcast(channel: string): void;
  logger?: ServiceLogger;
}

export interface LibraryRuntime {
  service: ILibraryService;
  /** 供问答使用的只读查询。 */
  catalog: LibraryCatalog;
  /** 资料库唯一的模型出口。 */
  gateway: LibraryModelGateway;
  /** 连接器登记在线文档的入口；只在进程内使用，不经过 RPC。 */
  remote: LibraryRemote;
  /** 公司文档助手用来对照文档编号；只读。 */
  remoteIndex: LibraryRemoteIndex;
  dataDir(): string;
  /** 停止整理并交还认领，关闭数据库。连接器要先停下，解析器在这之后由创建它的一方关闭。 */
  disposeAllAndWait(): Promise<void>;
}

/** 装配资料库。这里不读写磁盘：数据库和目录在第一次使用时才创建。 */
export function createLibrary(deps: LibraryDependencies): LibraryRuntime {
  const logger = deps.logger ?? createServiceLogger("library");
  const dataDir = () => deps.dataDir ?? join(getMcodeDataRootDir(), "library");
  const database = new LibraryDatabase(dataDir, logger, repairRolledBack);
  const notifier = new ChangeNotifier(deps.broadcast, logger);
  const gateway = createLibraryModelGateway({
    agent: deps.agent,
    models: deps.models,
    readSettings: () => database.read(readSettings),
    workspaceDir: () => join(dataDir(), "workspace"),
    logger,
  });
  const monitor: SourceMonitor = new SourceMonitor(
    database,
    {
      stateChanged: () => notifier.changed(),
      requeued: (documentId) => {
        queue.cancel([documentId]);
        queue.wake();
      },
    },
    logger,
  );
  const remoteOriginals = new RemoteOriginals({
    database,
    parser: deps.parser,
    onChanged: (_documentId, requeued) => {
      notifier.changed();
      if (requeued) queue.wake();
    },
    logger,
  });
  const queue: ReaderQueue = new ReaderQueue({
    database,
    parser: deps.parser,
    reader: createDocumentReader({ gateway, logger }),
    gateway,
    monitor,
    remoteOriginals,
    notifier,
    logger,
  });
  const originals = new OriginalReader(deps.parser, monitor, remoteOriginals);
  const remote = createLibraryRemote({
    database,
    originals: remoteOriginals,
    queue,
    notifier,
    logger,
  });
  const uploads = new LibraryUploads(database, dataDir, logger);
  return {
    service: createLibraryService({
      database,
      dataDir,
      gateway,
      monitor,
      notifier,
      originals,
      queue,
      uploads,
      logger,
    }),
    catalog: createLibraryCatalog({
      database,
      monitor,
      originals,
      remote: remoteOriginals,
      requestReading: (documentIds) => remote.requestReading({ documentIds }, "answer"),
      logger,
    }),
    gateway,
    remote,
    remoteIndex: createLibraryRemoteIndex(database, logger),
    dataDir,
    async disposeAllAndWait() {
      await queue.close();
      await uploads.close();
      notifier.cancel();
      await database.close();
    },
  };
}
