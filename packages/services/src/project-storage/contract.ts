import type {
  ProjectRepositoryContract,
  ProjectTaskRef,
} from "#src/project-storage/repository-contract.js";
export * from "#src/project-storage/repository-contract.js";
import type { DatabaseSync } from "node:sqlite";
import type { AppSettings } from "@mcode/shared";
import type { MigrationResult } from "@mcode/shared/sqlite-migrations";

export interface ProjectMigrationContext {
  /** 可信持库 Server 身份；不受客户端请求或旧 canonical route 影响。 */
  hostId?: string;
  backupDirectories: readonly string[];
  settings?: Pick<
    AppSettings,
    "lastWorkspaceSession" | "recentProjects" | "sourceServers" | "connectionProfiles"
  >;
  now?: () => number;
  warn?: (message: string, details?: Record<string, unknown>) => void;
}

/** 本机接管旧 Web 服务端身份的结果；hostIds 供其他按 hostId 持久化的数据沿用同一判定。 */
export interface StandaloneOwnerAdoption {
  hostIds: string[];
  projects: number;
  tasks: number;
}

/** Host 数据库的版本化迁移端口；不读取或修改 CLI db.sqlite。 */
export interface ProjectStorageContract {
  /** 加法升级后同事务交接旧版本新增行/删除/标题意图；每次启动调用，不重算已处理的 NULL。 */
  migrate(db: DatabaseSync, context: ProjectMigrationContext): Promise<MigrationResult>;
  repository(db: DatabaseSync, hostId?: string): ProjectRepositoryContract;
  /**
   * 仅供以本机身份持库的 Mcode Web 服务端启动时调用：把 3.17.1–4.3.0 写成
   * `remote:server:<主机名>` 的项目、任务和定时任务归到本机。幂等；迁移完成后、服务装配前执行。
   */
  adoptStandaloneServerOwner(db: DatabaseSync, currentHostId: string): StandaloneOwnerAdoption;
  admitTaskIdentity(
    db: DatabaseSync,
    task: ProjectTaskRef & { forkedFromTaskId?: string },
    hostId?: string,
  ): void;
}
