import type {
  EmbeddedBrowserSitePermissionRecord,
  EmbeddedBrowserSitePermissionStore,
} from "./embeddedBrowserPermissionPolicy.js";

interface SitePermissionsInput {
  store?: EmbeddedBrowserSitePermissionStore;
  logger: { warn: (...args: unknown[]) => void };
}

/** 一个分区的站点同意记录。公司网址分区有自己的一份，和通用内置浏览器互不影响。 */
export interface EmbeddedBrowserSitePermissions {
  get(origin: string, permission: string): "allow" | "deny" | undefined;
  snapshot(): EmbeddedBrowserSitePermissionRecord;
  write(origin: string, permission: string, state: "allow" | "deny"): Promise<void>;
  remove(origin: string, permission: string): Promise<void>;
  removeOrigin(origin: string): Promise<void>;
  clear(): Promise<void>;
}

/**
 * permission check/request handler 需要同步读取（Electron check handler 无异步版），
 * 因此记录常驻内存，持久化（store）在写路径异步落盘。
 */
export async function createEmbeddedBrowserSitePermissions(
  input: SitePermissionsInput,
): Promise<EmbeddedBrowserSitePermissions> {
  const { store, logger } = input;
  let record: EmbeddedBrowserSitePermissionRecord = {};
  if (store) {
    try {
      record = await store.load();
    } catch (error) {
      logger.warn("[embedded-browser-permission] site permission store load failed:", error);
    }
  }
  const persist = async (): Promise<void> => {
    if (!store) return;
    try {
      await store.persist(record);
    } catch (error) {
      // 内存记录已生效，落盘失败只降级为重启后回退到「每次询问」，不阻塞决策。
      logger.warn("[embedded-browser-permission] site permission store persist failed:", error);
    }
  };
  return {
    get: (origin, permission) => record[origin]?.[permission],
    snapshot: () => structuredClone(record),
    async write(origin, permission, state) {
      record[origin] = { ...record[origin], [permission]: state };
      await persist();
    },
    async remove(origin, permission) {
      const permissions = record[origin];
      if (!permissions) return;
      const next = { ...permissions };
      delete next[permission];
      if (Object.keys(next).length === 0) delete record[origin];
      else record[origin] = next;
      await persist();
    },
    async removeOrigin(origin) {
      delete record[origin];
      await persist();
    },
    async clear() {
      record = {};
      await persist();
    },
  };
}

/**
 * 通用内置浏览器的记录：设置页「网站权限」与「清除浏览器数据」经同一模块读写，保证与决策口径一致。
 * 模块级单例与 getPluginSandboxHost 同款模式：main 进程单实例，无并发写竞争。
 */
let active: EmbeddedBrowserSitePermissions | null = null;

export async function initEmbeddedBrowserSitePermissions(
  input: SitePermissionsInput,
): Promise<EmbeddedBrowserSitePermissions> {
  active = await createEmbeddedBrowserSitePermissions(input);
  return active;
}

export function getEmbeddedBrowserSitePermissionSnapshot(): EmbeddedBrowserSitePermissionRecord {
  return active?.snapshot() ?? {};
}

export async function writeEmbeddedBrowserSitePermission(
  origin: string,
  permission: string,
  state: "allow" | "deny",
): Promise<void> {
  await active?.write(origin, permission, state);
}

/** state 传 "ask" 表示删除该条记录（回到每次询问）。 */
export async function removeEmbeddedBrowserSitePermission(
  origin: string,
  permission: string,
): Promise<void> {
  await active?.remove(origin, permission);
}

export async function removeEmbeddedBrowserSitePermissionOrigin(origin: string): Promise<void> {
  await active?.removeOrigin(origin);
}

export async function clearEmbeddedBrowserSitePermissions(): Promise<void> {
  await active?.clear();
}
