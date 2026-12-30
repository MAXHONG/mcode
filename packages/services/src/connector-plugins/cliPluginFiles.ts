import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { MCODE_PLUGINS_MARKETPLACE_ID } from "@mcode/shared";
import {
  checkPluginMarketplaceSignature,
  type PluginRevocation,
  readPluginRevocations,
} from "@mcode/shared/plugin-marketplace-signature";
import { isMissing, readManifest, sha256 } from "./packageFiles.js";

/** plugins.dirs 声明的本地目录，CLI 给它们的市场名。 */
export const LOCAL_FOLDER_MARKETPLACE = "inline";

export interface CliPluginFiles {
  /** 和插件有关的内容的摘要；没有变就不需要再问 CLI。 */
  stamp: string;
  /** 有插件声明了连接器。没有时不需要启动 CLI。 */
  declaresConnectors: boolean;
  /** 文件里已经写明停用或卸载，不用等 CLI 回答。 */
  isOff(pluginId: string): boolean;
  /** 停用的也算；拿不准时当作还在，因为卸载会删掉登录信息。 */
  isInstalled(pluginId: string): boolean;
  /** 插件装在哪里的摘要。换了位置就是另一套插件，不能拿来判断原来的卸载了没有。 */
  location: string;
  /** 市场登记的地址的摘要；市场已经删掉时为 null。 */
  originOf(marketplace: string): string | null;
  /** Mcode 自己的市场上次更新的时间；没有登记这个市场时为 null。 */
  marketRefreshedAt: number | null;
  /** Mcode 自己的市场清单在本机，并且签名是对的。 */
  marketSigned: boolean;
  /** 市场要求停用的版本；读不出来或签名不对时为 null，要沿用上一次的。 */
  revocations: readonly PluginRevocation[] | null;
  /** 上面这些内容来自哪些文件。 */
  paths: readonly string[];
}

/**
 * 直接读 CLI 的插件记录。这些文件归 CLI 所有，这里只读，用来省掉不必要的 CLI 进程，以及比 CLI 更快
 * 地发现停用。能不能启用始终以 CLI 的 plugins/list 为准。
 */
export async function readCliPluginFiles(): Promise<CliPluginFiles> {
  const config = asRecord(await readJson(configPath()).catch(ignoreInvalidJson));
  const storage = storageRoot(config);
  const settings = asRecord(config.plugins);
  const record = await readReplacedJson(join(storage, INSTALLED_FILE));
  const installed = installedPlugins(record);
  const folders = strings(settings.dirs).map((path) => ({
    marketplace: LOCAL_FOLDER_MARKETPLACE,
    root: resolveHome(path),
  }));
  const plugins = await Promise.all(
    [...installed, ...folders].map(async ({ marketplace, root }) => {
      const { name, connectors } = asRecord(await readManifest(root));
      return { root, connectors, id: typeof name === "string" ? `${name}@${marketplace}` : null };
    }),
  );
  const ids = new Set([...installed.map(({ id }) => id), ...plugins.map(({ id }) => id)]);
  // 本地目录可能在没有插上的硬盘里，读不到名字时不能当作卸载。
  const unknownFolder = plugins.slice(installed.length).some(({ id }) => id === null);
  // CLI 卸载最后一个插件也会留下记录文件。文件不在，多半是目录被移走了，同样不能当作卸载。
  const isInstalled = (pluginId: string) =>
    record === undefined ||
    ids.has(pluginId) ||
    (unknownFolder && pluginId.endsWith(`@${LOCAL_FOLDER_MARKETPLACE}`));

  const marketsPath = join(storage, "known_marketplaces.json");
  const markets = marketplaces(await readReplacedJson(marketsPath).catch(ignoreInvalidJson));
  const enabled = asRecord(settings.enabledPlugins);
  const declaring = plugins.filter(({ connectors }) => connectors !== undefined);
  const market = await readMcodeMarket(storage);
  return {
    stamp: sha256(JSON.stringify([storage, settings, installed, declaring])),
    declaresConnectors: declaring.length > 0,
    isOff: (pluginId) =>
      settings.enabled === false || enabled[pluginId] === false || !isInstalled(pluginId),
    isInstalled,
    location: sha256(storage),
    originOf: (marketplace) => markets.get(marketplace)?.origin ?? null,
    marketRefreshedAt: markets.get(MCODE_PLUGINS_MARKETPLACE_ID)?.refreshedAt ?? null,
    marketSigned: market.signed,
    revocations: market.revocations,
    paths: [configPath(), join(storage, INSTALLED_FILE), marketManifestPath(storage)],
  };
}

/** 大小、时间或 inode 变了，才值得重新读一遍。 */
export async function fileSignature(paths: readonly string[]): Promise<string> {
  const parts = await Promise.all(
    paths.map(async (path) => {
      const info = await stat(path).catch(() => null);
      return info ? `${info.size}:${info.mtimeMs}:${info.ino}` : "";
    }),
  );
  return parts.join("|");
}

const INSTALLED_FILE = "installed_plugins.json";

/** CLI 的用户配置固定在主目录，不跟随 Mcode 的数据目录。 */
function configPath(): string {
  return join(homedir(), ".mcode", "cli", "config.json");
}

/** 和 CLI 的取法相同：环境变量优先，其次是用户配置。 */
function storageRoot(config: Record<string, unknown>): string {
  const configured = process.env.MCODE_STORAGE_DIR?.trim() || asRecord(config.storage).dir;
  const root = resolveHome(typeof configured === "string" && configured ? configured : "~/.mcode");
  return join(basename(root) === "cli" ? root : join(root, "cli"), "plugins");
}

function resolveHome(path: string): string {
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return isAbsolute(path) ? path : resolve(path);
}

interface InstalledPlugin {
  id: string;
  marketplace: string;
  root: string;
}

/** 记录有数组和按 id 分组两种写法。 */
function installedPlugins(file: unknown): InstalledPlugin[] {
  const { plugins } = asRecord(file);
  const records: Record<string, unknown>[] = Array.isArray(plugins)
    ? plugins.map(asRecord)
    : Object.entries(asRecord(plugins)).flatMap(([id, value]) =>
        [value].flat().map((record) => ({ ...asRecord(record), id })),
      );
  return records.flatMap(({ id, installPath }) =>
    typeof id === "string" && typeof installPath === "string"
      ? [{ id, marketplace: id.slice(id.lastIndexOf("@") + 1), root: installPath }]
      : [],
  );
}

function marketplaces(file: unknown): Map<string, { origin: string; refreshedAt: number }> {
  const { marketplaces: records } = asRecord(file);
  return new Map(
    (Array.isArray(records) ? records : Object.values(asRecord(records))).map((item) => {
      const record = asRecord(item);
      const { source, url, repo, path } = asRecord(record.source);
      return [
        String(record.id),
        {
          // 地址里可能有访问口令，只留摘要。
          origin: sha256(JSON.stringify([source, url, repo, path])),
          refreshedAt: Date.parse(String(record.lastUpdated)) || 0,
        },
      ];
    }),
  );
}

/** Mcode 自己的市场清单。缓存里可能是旧版本留下的同名市场，或者被改过的内容，签名不对的不采信。 */
async function readMcodeMarket(
  storage: string,
): Promise<{ signed: boolean; revocations: PluginRevocation[] | null }> {
  const path = marketManifestPath(storage);
  const folder = dirname(path);
  // CLI 把整个目录一起换掉，换到一半时只有上一份。
  const previous = join(dirname(folder), `.${basename(folder)}.backup`, basename(path));
  try {
    const manifest = (await readJson(path)) ?? (await readJson(previous));
    if (manifest === undefined) return { signed: false, revocations: [] };
    const document = asRecord(manifest);
    const signed =
      document.name === MCODE_PLUGINS_MARKETPLACE_ID &&
      checkPluginMarketplaceSignature(document).ok;
    return { signed, revocations: signed ? readPluginRevocations(document) : null };
  } catch {
    return { signed: false, revocations: null };
  }
}

function marketManifestPath(storage: string): string {
  return join(storage, "marketplaces", MCODE_PLUGINS_MARKETPLACE_ID, "marketplace.json");
}

/** CLI 替换单个文件时，Windows 上有一瞬间只有备份。 */
async function readReplacedJson(path: string): Promise<unknown> {
  return (
    (await readJson(path)) ?? (await readJson(join(dirname(path), `.${basename(path)}.backup`)))
  );
}

/** 文件不存在时返回 undefined；读不懂时抛错，由调用方保留上一次的结果。 */
async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** 用户手改坏了配置文件时，CLI 按空配置运行，这里要得到一样的结果。 */
function ignoreInvalidJson(error: unknown): undefined {
  if (error instanceof SyntaxError) return undefined;
  throw error;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
