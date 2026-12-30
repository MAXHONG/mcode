import {
  MCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  MCODE_PLUGINS_MARKETPLACE_ID,
  type McodePluginMarketplaceSummary,
} from "@mcode/shared";
import { DEFAULT_MARKETPLACE_ID } from "@/settings/recommendedPlugins.js";

// 官方插件在 agent 侧的 source 取值；其余取值（如 inline 本地目录）一律按「内置」处理。
// 注意: 从市场安装的插件 source 为 "cache"，其真实归属在 plugin.marketplace 上。
const MARKETPLACE_INSTALLED_SOURCE = "cache";

const DEFAULT_MARKETPLACE_NAME_IDS: ReadonlyMap<string, string> = new Map([
  [MCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID, "plugin.discovery.official"],
  [MCODE_PLUGINS_MARKETPLACE_ID, "settings.plugins.marketplace.mcodePlugins"],
  [DEFAULT_MARKETPLACE_ID, "settings.plugins.marketplace.claudeCodePlugins"],
]);

/**
 * 把 marketplace id 解析为对用户友好的展示名：
 * 默认市场用界面语言的名称，其余用 marketplaces 概览里的 name，缺失时回落到原始 id。
 * 纯函数，便于在目录标题栏与已安装来源标签间复用同一套命名。
 */
export function resolveMarketplaceDisplayName(
  marketplaceId: string,
  marketplaces: readonly McodePluginMarketplaceSummary[],
  formatMessage: (messageId: string) => string,
): string {
  const messageId = DEFAULT_MARKETPLACE_NAME_IDS.get(marketplaceId);
  if (messageId) return formatMessage(messageId);
  const matched = marketplaces.find((marketplace) => marketplace.id === marketplaceId);
  return matched?.name ?? marketplaceId;
}

/**
 * 市场上次刷新失败时怎么告诉用户，null 表示不提示：
 * - Claude 官方市场的任何失败，以及 mcode-plugins 这一次没有读到（断网）。它们是自动加上的，用户
 *   做不了什么，已有的目录也照常可用；
 * - `unread`：从来没有读到过，看不到里面的插件，不能当作“没有插件”；
 * - `rejected`：mcode-plugins 的清单没有通过校验，没有采用；
 * - `failed`：其他市场，显示原始原因。
 */
export function marketplaceRefreshFailureKind({
  id,
  refreshFailure,
  lastUpdated,
  pluginCount,
}: Pick<McodePluginMarketplaceSummary, "id" | "refreshFailure" | "lastUpdated" | "pluginCount">):
  | "failed"
  | "rejected"
  | "unread"
  | null {
  if (!refreshFailure || id === DEFAULT_MARKETPLACE_ID) return null;
  const fromMcode = id === MCODE_PLUGINS_MARKETPLACE_ID;
  if (fromMcode && refreshFailure.code !== "plugin_marketplace_unavailable") return "rejected";
  if (!lastUpdated && pluginCount === 0) return "unread";
  return fromMcode ? null : "failed";
}

type FormatMessage = (messageId: string, values?: Record<string, string>) => string;

/** 有市场从来没有读到过时的说明；没有时为 null。 */
export function unreadMarketplacesText(
  marketplaces: readonly McodePluginMarketplaceSummary[],
  formatMessage: FormatMessage,
): string | null {
  const names = marketplaces
    .filter((marketplace) => marketplaceRefreshFailureKind(marketplace) === "unread")
    .map(({ id }) => `“${resolveMarketplaceDisplayName(id, marketplaces, formatMessage)}”`);
  if (names.length === 0) return null;
  return formatMessage("settings.plugins.store.unread", {
    names: names.join(formatMessage("common.listSeparator")),
  });
}

/**
 * 刷新失败时 store 里只有一句英文原因，看不出是哪个市场、装好的插件还能不能用，换成完整的说明。
 * 从来没有读到过的市场由 unreadMarketplacesText 说明，这里返回 null；其他错误原样返回。
 */
export function describeMarketplaceError(
  error: string,
  marketplaces: readonly McodePluginMarketplaceSummary[],
  formatMessage: FormatMessage,
): string | null {
  const failed = marketplaces.find(({ refreshFailure }) => refreshFailure?.message === error);
  if (!failed) return error;
  const kind = marketplaceRefreshFailureKind(failed);
  if (kind === "unread") return null;
  if (kind !== "failed") return error;
  const name = resolveMarketplaceDisplayName(failed.id, [failed], formatMessage);
  return formatMessage("settings.plugins.store.refreshFailed", { name });
}

/**
 * 已安装插件的来源标签，只分两类：
 * - 从市场安装 (source==="cache") → 「从 {市场名} 安装」；
 * - 其它 (official / inline 等) → 「内置」。
 */
export function resolvePluginSourceLabel(input: {
  source: string;
  marketplace: string;
  marketplaces: readonly McodePluginMarketplaceSummary[];
  builtinLabel: string;
  formatMessage: (messageId: string) => string;
  formatFromMarketplace: (marketplaceName: string) => string;
}): string {
  if (input.source !== MARKETPLACE_INSTALLED_SOURCE) {
    return input.builtinLabel;
  }
  const marketplaceName = resolveMarketplaceDisplayName(
    input.marketplace,
    input.marketplaces,
    input.formatMessage,
  );
  return input.formatFromMarketplace(marketplaceName);
}
