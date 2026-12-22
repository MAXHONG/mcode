import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { parseRemoteWorkspaceIdentity } from "@mcode/shared";
import type { StandaloneOwnerAdoption } from "#src/project-storage/contract.js";
import { ensureHost } from "#src/project-storage/legacy-tasks.js";
import { uniqueProjectName } from "#src/project-storage/migrate-projects.js";

const LOCAL_HOST_ID = "local";
const installationId = z.string().uuid();

/**
 * SSH/WSL/Docker 的 Source Server Core 使用安装级 UUID 作为持库身份；Mcode Web 服务端用的是
 * 主机名或 MCODE_SERVER_ID。两者可能在同一台机器上共用一个库，Core 的数据仍归 Core，不能接管。
 */
function isStandaloneServerHost(hostId: string): boolean {
  const serverId = parseRemoteWorkspaceIdentity(`${hostId}:/`)?.sourceServerId;
  return serverId !== undefined && !installationId.safeParse(serverId).success;
}

/**
 * Bug 原因：3.17.1 起 Mcode Web 服务端以 `remote:server:<主机名>` 持库，首次启动把用户原有的
 * 项目、任务和定时任务都写成了这个身份。Web 服务端改回本机持库后，这些行不在本机视图里，
 * 用户会看到历史记录全部消失。
 *
 * 修复：把它们一次性归到本机。只改 host_id 与重名项目的名字，不改目录、归档、置顶和 CLI 事实；
 * 主机名变过（容器重建、改名）的旧身份一并接管。没有剩余行时不产生写入，可以每次启动调用。
 */
export function adoptStandaloneServerOwner(
  db: DatabaseSync,
  currentHostId: string,
): StandaloneOwnerAdoption {
  // 桌面连接过的远端设备带 target_json，属于控制端目录，不是本机持库身份。
  const servers = db
    .prepare("SELECT host_id FROM hosts WHERE kind='server' AND target_json IS NULL")
    .all() as Array<{ host_id: string }>;
  const hostIds = servers
    .map((row) => row.host_id)
    .filter((hostId) => hostId === currentHostId || isStandaloneServerHost(hostId));
  const adoption: StandaloneOwnerAdoption = { hostIds, projects: 0, tasks: 0 };
  if (!hostIds.length) return adoption;

  db.exec("BEGIN IMMEDIATE");
  try {
    ensureHost(db, LOCAL_HOST_ID, LOCAL_HOST_ID);
    for (const hostId of hostIds) {
      const projects = db
        .prepare(
          "SELECT project_id,name,deleted FROM projects WHERE host_id=? ORDER BY position,project_id",
        )
        .all(hostId) as Array<{ project_id: string; name: string; deleted: number }>;
      for (const project of projects) {
        // 同机桌面版可能已有同名本机项目；(host_id,name) 对未删除项目唯一。
        const name = project.deleted
          ? project.name
          : uniqueProjectName(db, LOCAL_HOST_ID, project.name);
        db.prepare("UPDATE projects SET host_id=?,name=? WHERE project_id=?").run(
          LOCAL_HOST_ID,
          name,
          project.project_id,
        );
      }
      adoption.projects += projects.length;
      // workspace_key 带远端身份的行是控制端影子数据，不是本机会话。(host_id,task_id) 已有
      // 本机行时保留本机行，不覆盖。
      adoption.tasks += Number(
        db
          .prepare(
            "UPDATE OR IGNORE tasks SET host_id=? WHERE host_id=? AND workspace_key NOT LIKE 'remote:%'",
          )
          .run(LOCAL_HOST_ID, hostId).changes,
      );
      for (const table of ["automations", "off_peak_tasks"])
        db.prepare(
          `UPDATE ${table} SET host_id=? WHERE host_id=? AND workspace_key NOT LIKE 'remote:%'`,
        ).run(LOCAL_HOST_ID, hostId);
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  return adoption;
}
