export interface DefaultPluginMarketplace {
  id: string;
  source: string;
  name: string;
  description: string;
  pluginCount: number;
  lastUpdated?: string;
}

export const MCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "zcode-plugins-official";

/**
 * Mcode 自己维护的插件市场，由本仓库打包发布，目前放第三方连接器。清单必须带有效签名
 * （docs/plugins/mcode-plugins-marketplace.md）。id 写在每个插件的完整 id 里，地址写在老用户的
 * 登记记录里，发布以后都不能改。
 */
export const MCODE_PLUGINS_MARKETPLACE_ID = "mcode-plugins";
export const MCODE_PLUGINS_MARKETPLACE_URL = "https://mcode.hjh.im/plugins/marketplace.json";

/**
 * Claude Code 官方市场（GitHub git 源）。它不是 Mcode 的强依赖：GitHub 不可达时刷新必然失败，
 * 该失败不应作为错误提示打扰用户，UI 侧按此 id 静默处理其刷新失败（任何原因）。
 */
export const CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "claude-plugins-official";

/** Settings 三类资源发现共用；Bootstrap 单测与官方 definition 的 defaultEnabled 机械对照。 */
export const DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  "browser-use@zcode-plugins-official",
  "image-search@zcode-plugins-official",
  "documents@zcode-plugins-official",
  "pdf@zcode-plugins-official",
  "presentations@zcode-plugins-official",
  "spreadsheets@zcode-plugins-official",
  // node_repl 宿主：不进市场、不对用户露出，也不贡献任何 skill/command/subagent，但必须
  // 始终可用 —— node_repl 的注册门禁是「Browser Use 或 Computer Use 任一启用」，宿主自己
  // 不参与那个判断。Browser Use 默认开着，宿主若默认关就等于它上来就没有宿主。
  "node-repl-host@zcode-plugins-official",
  "skill-creator@zcode-plugins-official",
  "plugin-creator@zcode-plugins-official",
  "mcode-guide@zcode-plugins-official",
  "mcode-site@zcode-plugins-official",
  // 电脑控制和交互视图默认关闭，故 computer-use、visualize 不在此名单内。
  // 该集合必须与 official-plugin-definitions.ts 里标了 defaultEnabled 的插件逐一对应，
  // bootstrap 的「Settings 默认启用集合与 CLI 的官方插件声明一致」单测机械对照两者。
]);

export const DEFAULT_PLUGIN_MARKETPLACES: DefaultPluginMarketplace[] = [
  {
    // Mcode 官方唯一市场：本地 seed 分片与 CDN 分片在 Agent storage 内合并。
    // CDN manifest 的 name 必须与该 canonical id 一致。
    id: MCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    source: "https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json",
    name: MCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    description: "Official Mcode plugins marketplace: built-in and community plugins for Mcode.",
    pluginCount: 0,
  },
  {
    id: MCODE_PLUGINS_MARKETPLACE_ID,
    source: MCODE_PLUGINS_MARKETPLACE_URL,
    name: MCODE_PLUGINS_MARKETPLACE_ID,
    description: "Connectors and other plugins reviewed and signed by the Mcode maintainers.",
    pluginCount: 0,
  },
  {
    id: CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    source: "anthropics/claude-plugins-official",
    name: CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    description:
      "Directory of popular Claude Code extensions including development tools, productivity plugins, and MCP integrations",
    // 只内置官方 catalog 来源，不把远端 manifest 快照打包进仓库；首次刷新前数量未知。
    pluginCount: 0,
  },
];

// 商店「公开」「社区」分段的来源：官方市场（内置与 CDN 不再拆分身份）和 Mcode 自己维护的市场。
export const PUBLIC_STORE_MARKETPLACE_IDS = [
  MCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  MCODE_PLUGINS_MARKETPLACE_ID,
] as const;

export function isPublicStoreMarketplaceId(id: string): boolean {
  return (PUBLIC_STORE_MARKETPLACE_IDS as readonly string[]).includes(id);
}
