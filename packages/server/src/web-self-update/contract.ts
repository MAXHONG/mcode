/**
 * web-self-update 对外契约：Linux Web 发行版 `/api/web-update/*` 的 manifest 规则与路由注册。
 * 规则与 scripts/mcode-distribution/self-update.mjs（`mcode update`）保持一致，见 specs/mcode-unified-distribution.md。
 */

/** 通过校验的 latest.json。 */
export interface ReleaseManifest {
  /** 严格 SemVer（无前导 v、无构建元数据）。 */
  version: string;
  /** 恰好为 `mcode-<version>.tar.gz`。 */
  tarball: string;
  /** 64 位小写十六进制 SHA-256。 */
  sha256: string;
}

export type ReleaseManifestCheck =
  | { ok: true; manifest: ReleaseManifest }
  | { ok: false; reason: string };

/** 最近一次后台下载 / 安装失败的信息，随 `/api/web-update/status` 返回给 Web UI。 */
export interface WebSelfUpdateError {
  message: string;
  version?: string;
  /** 失败时间（epoch ms）。 */
  at: number;
}

export interface WebSelfUpdateRouteOptions {
  /** 当前运行版本（MCODE_VERSION）。 */
  currentVersion: string;
  log: (...args: unknown[]) => void;
  /** 换成新版本之前先收尾（交还租约、保存进度）；自己限时，不能一直等。 */
  beforeRestart?: () => Promise<void>;
}
