/**
 * web-self-update 标准调用示例：校验 latest.json 并判断是否需要升级。
 */
import { isNewerVersion, validateReleaseManifest } from "./index.js";

export function exampleShouldOfferUpdate(raw: unknown, currentVersion: string): string | null {
  const checked = validateReleaseManifest(raw);
  if (!checked.ok) return null;
  return isNewerVersion(checked.manifest.version, currentVersion) ? checked.manifest.version : null;
}
