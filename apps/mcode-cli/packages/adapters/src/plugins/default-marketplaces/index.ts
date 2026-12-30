import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MCODE_OFFICIAL_PLUGIN_MARKETPLACE, MCODE_PLUGINS_MARKETPLACE } from "@mcode/contracts";
import {
  checkPluginMarketplaceSignature,
  readPluginMarketplaceRevision,
} from "@mcode/shared/plugin-marketplace-signature";
import { recoverAtomicTargetSync, writeFileAtomically } from "../atomic-directory.js";
import { isRecord } from "../helpers.js";
import { PluginSourceMaterializationError } from "../source-errors.js";
import type { McodePluginsAdmission } from "./contract.js";

export type { McodePluginsAdmission } from "./contract.js";

/**
 * 默认市场的长期状态。不放进 known_marketplaces.json：每次刷新都会重写那个文件，旧版客户端重写时
 * 还会丢掉不认识的字段，已接受的最大版次就可能跟着变小。
 */
const DEFAULT_MARKETPLACES_FILE = "default-marketplaces.json";

interface DefaultMarketplaceState {
  /** 用户移除过的默认市场，不再自动补回。 */
  removed: string[];
  /** mcode-plugins 接受过的最大版次。 */
  mcodePluginsRevision: number;
}

function readState(storageRoot: string): DefaultMarketplaceState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      readFileSync(recoverAtomicTargetSync(join(storageRoot, DEFAULT_MARKETPLACES_FILE)), "utf8"),
    );
  } catch {
    parsed = undefined;
  }
  const state = isRecord(parsed) ? parsed : {};
  return {
    removed: Array.isArray(state.removed)
      ? state.removed.filter((id): id is string => typeof id === "string")
      : [],
    mcodePluginsRevision: Number.isSafeInteger(state.mcodePluginsRevision)
      ? (state.mcodePluginsRevision as number)
      : 0,
  };
}

async function writeState(storageRoot: string, state: DefaultMarketplaceState): Promise<void> {
  await writeFileAtomically(
    join(storageRoot, DEFAULT_MARKETPLACES_FILE),
    `${JSON.stringify({ version: 1, ...state }, null, 2)}\n`,
  );
}

export function readRemovedDefaultMarketplaceIds(storageRoot: string): ReadonlySet<string> {
  return new Set(readState(storageRoot).removed);
}

/** 记下用户移除了哪个默认市场。官方市场承载内置插件的目录，移除后仍会补回，所以不记。 */
export async function recordRemovedDefaultMarketplace(
  storageRoot: string,
  marketplace: string,
): Promise<void> {
  if (marketplace === MCODE_OFFICIAL_PLUGIN_MARKETPLACE) return;
  const state = readState(storageRoot);
  if (state.removed.includes(marketplace)) return;
  await writeState(storageRoot, { ...state, removed: [...state.removed, marketplace] });
}

/**
 * 决定能不能采用刚取到的 mcode-plugins 清单。版次先记下再换缓存：中途失败时，同一版次下次仍可采用，
 * 而更旧的已经回不来。
 */
export async function admitMcodePluginsManifest({
  cached,
  manifest,
  storageRoot,
}: McodePluginsAdmission): Promise<void> {
  if (manifest.name !== MCODE_PLUGINS_MARKETPLACE) {
    throw untrusted(`expected the name ${MCODE_PLUGINS_MARKETPLACE}`);
  }
  const signature = checkPluginMarketplaceSignature(manifest);
  if (!signature.ok) throw untrusted(signature.reason);
  const revision = readPluginMarketplaceRevision(manifest);
  if (revision === null) throw untrusted("missing or invalid revision");
  const state = readState(storageRoot);
  const accepted = Math.max(
    state.mcodePluginsRevision,
    (cached && readPluginMarketplaceRevision(cached)) ?? 0,
  );
  if (revision < accepted) {
    throw untrusted(`revision ${revision} is older than the accepted revision ${accepted}`);
  }
  if (revision > state.mcodePluginsRevision) {
    await writeState(storageRoot, { ...state, mcodePluginsRevision: revision });
  }
}

/** 旧版本留下的同名目录和被改过的缓存都没有有效签名，不能当作 mcode-plugins 使用。 */
export function isMcodePluginsManifestTrusted(manifest: Record<string, unknown>): boolean {
  return (
    manifest.name === MCODE_PLUGINS_MARKETPLACE && checkPluginMarketplaceSignature(manifest).ok
  );
}

function untrusted(reason: string): Error {
  return new PluginSourceMaterializationError(
    "plugin_marketplace_untrusted",
    `Marketplace manifest was not accepted: ${reason}`,
  );
}
