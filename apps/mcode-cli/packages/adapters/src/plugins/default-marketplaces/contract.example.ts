import type { McodePluginsAdmission } from "./contract.js";
import { admitMcodePluginsManifest, isMcodePluginsManifestTrusted } from "./index.js";

/** 缓存没有有效签名时不能拿它的版次兜底；清单被接受以后才能替换缓存。 */
export async function replaceCacheExample(
  { cached, manifest, storageRoot }: McodePluginsAdmission,
  replaceCache: () => Promise<void>,
): Promise<void> {
  await admitMcodePluginsManifest({
    cached: cached && isMcodePluginsManifestTrusted(cached) ? cached : undefined,
    manifest,
    storageRoot,
  });
  await replaceCache();
}
