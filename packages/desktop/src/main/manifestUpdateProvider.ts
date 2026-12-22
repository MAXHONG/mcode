import { posix } from "node:path";
import type { CustomPublishOptions, PackageFileInfo } from "builder-util-runtime";
import {
  DEFAULT_MCODE_ENDPOINT_ORIGIN,
  normalizeMcodeEndpointOrigin,
  toBearerAuthorization,
  type ElectronReleaseChannel,
} from "@mcode/shared";
import {
  checkUpdateManifestSignature,
  TRUSTED_UPDATE_PUBLIC_KEYS,
} from "@mcode/shared/update-signature";
import {
  Provider,
  AppImageUpdater,
  DebUpdater,
  RpmUpdater,
  PacmanUpdater,
  type AppUpdater,
  type ResolvedUpdateFileInfo,
  type UpdateFileInfo,
  type UpdateInfo,
} from "electron-updater";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider.js";
import { parse as parseYaml } from "yaml";

export const ELECTRON_MANIFEST_API_PATH = "/api/v1/releases/electron/manifest";

const MANIFEST_ACCEPT_HEADER = "application/x-yaml,text/yaml,text/plain,*/*";

export interface ManifestUpdateProviderOptions extends CustomPublishOptions {
  endpointOrigin?: string;
  manifestUrl?: string;
  deviceMid?: string;
  releasePlatform?: string;
  releaseChannel?: ElectronReleaseChannel;
  resolveEndpointOrigin?: () => string | Promise<string>;
  resolveReleaseChannel?: () => ElectronReleaseChannel | Promise<ElectronReleaseChannel>;
  resolveMcodeJwtToken?: () => Promise<string | null | undefined>;
}

function normalizeReleaseChannel(channel: string | null | undefined): ElectronReleaseChannel {
  return channel === "preview" ? "preview" : "stable";
}

function mapReleaseChannelToApiValue(channel: ElectronReleaseChannel): string {
  return channel === "preview" ? "3" : "1";
}

function mapElectronReleaseArch(arch: string): string {
  switch (arch) {
    case "arm64":
      return "aarch64";
    case "x64":
      return "x86_64";
    case "ia32":
      return "x86";
    default:
      return arch;
  }
}

function mapElectronReleasePlatform(platform: NodeJS.Platform): string {
  switch (platform) {
    case "win32":
      return "windows";
    case "darwin":
      return "darwin";
    case "linux":
      return "linux";
    default:
      return platform;
  }
}

export function getElectronReleasePlatform(
  platform: NodeJS.Platform = process.platform,
  arch = process.env["TEST_UPDATER_ARCH"] || process.arch,
): string {
  return `${mapElectronReleasePlatform(platform)}-${mapElectronReleaseArch(arch)}`;
}

export function buildElectronManifestUrl(options: {
  endpointOrigin: string;
  manifestUrl?: string;
  platform: string;
  deviceMid?: string;
  channel: ElectronReleaseChannel;
}): URL {
  const url = options.manifestUrl?.trim()
    ? new URL(options.manifestUrl.trim())
    : new URL(ELECTRON_MANIFEST_API_PATH, normalizeMcodeEndpointOrigin(options.endpointOrigin));
  url.searchParams.set("platform", options.platform);
  if (options.deviceMid?.trim()) {
    url.searchParams.set("device_mid", options.deviceMid.trim());
  }
  url.searchParams.set("channel", mapReleaseChannelToApiValue(options.channel));
  return url;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function readManifestFileList(updateInfo: UpdateInfo): UpdateFileInfo[] {
  if (Array.isArray(updateInfo.files) && updateInfo.files.length > 0) {
    return updateInfo.files;
  }

  const legacyInfo = updateInfo as UpdateInfo & {
    path?: unknown;
    sha2?: unknown;
    sha512?: unknown;
  };
  if (typeof legacyInfo.path === "string") {
    return [
      {
        url: legacyInfo.path,
        ...(typeof legacyInfo.sha2 === "string" ? { sha2: legacyInfo.sha2 } : {}),
        ...(typeof legacyInfo.sha512 === "string" ? { sha512: legacyInfo.sha512 } : {}),
      } as UpdateFileInfo,
    ];
  }

  throw new Error("Manifest update info does not contain files or path");
}

function resolveManifestUrl(pathname: string, baseUrl: URL): URL {
  return new URL(pathname, baseUrl);
}

function getLinuxUpdateExtensions(updater: AppUpdater): readonly string[] | null {
  // Linux 的实际更新器由安装包类型决定，不能把 deb/rpm/pacman 统一当作
  // 不支持更新的产物删除；复用已有 updater 实例，避免再次读取安装类型产生分歧。
  if (updater instanceof AppImageUpdater) return [".appimage"];
  if (updater instanceof DebUpdater) return [".deb"];
  if (updater instanceof RpmUpdater) return [".rpm"];
  if (updater instanceof PacmanUpdater) return [".pkg.tar.zst", ".pacman"];
  return null;
}

function resolveManifestFiles(
  updateInfo: UpdateInfo,
  baseUrl: URL,
  linuxExtensions: readonly string[] | null,
): ResolvedUpdateFileInfo[] {
  const updateFiles = readManifestFileList(updateInfo).filter((file) => {
    const pathname = resolveManifestUrl(file.url, baseUrl).pathname.toLowerCase();
    return !linuxExtensions || linuxExtensions.some((extension) => pathname.endsWith(extension));
  });
  // 缺少当前格式时，上游 findFile 会回退其他包或返回 undefined，
  // 随后报非法缓存路径/TypeError；在解析边界失败，禁止跨安装格式更新。
  if (updateFiles.length === 0) {
    throw new Error(`Manifest contains no update file for ${linuxExtensions?.join(" / ")}`);
  }
  const resolved: ResolvedUpdateFileInfo[] = updateFiles.map((fileInfo) => {
    if (!fileInfo.sha512 && !("sha2" in fileInfo && fileInfo.sha2)) {
      throw new Error(`Manifest file is missing checksum: ${fileInfo.url}`);
    }

    const url = resolveManifestUrl(fileInfo.url, baseUrl);
    // PacmanUpdater 仍用 .pacman 后缀识别缓存名，.pkg.tar.zst 会退回
    // info.url；只给缓存提供文件名，避免完整 URL 被拼进 pending/temp-https:/...。
    const info = linuxExtensions?.includes(".pkg.tar.zst")
      ? { ...fileInfo, url: posix.basename(decodeURIComponent(url.pathname)) }
      : fileInfo;
    return {
      url,
      info,
    } satisfies ResolvedUpdateFileInfo;
  });

  const packages = isRecord((updateInfo as { packages?: unknown }).packages)
    ? ((updateInfo as { packages?: Record<string, PackageFileInfo> }).packages ?? null)
    : null;
  const packageInfo = packages?.[process.arch] ?? packages?.ia32;
  if (packageInfo && resolved[0]) {
    resolved[0].packageInfo = {
      ...packageInfo,
      path: resolveManifestUrl(packageInfo.path, baseUrl).href,
    };
  }

  return resolved;
}

/**
 * Mcode 官网（https://mcode.hjh.im，源码在私有仓库 MAXHONG/mcode-web）托管全部发布产物：
 * `download/latest/<file>` 始终指向最新正式版本，各平台读取各自的 electron-builder 更新清单。
 *
 * 修复原因：仓库为私有时 GitHub Releases 的 `releases/latest/download/` 对匿名请求返回 404，
 * 已安装的客户端永远检查不到更新。官网对匿名公开、支持 Range（差分下载 / 断点续传）。
 */
export const MCODE_WEBSITE_ORIGIN = "https://mcode.hjh.im";
export const MCODE_LATEST_DOWNLOAD_URL = `${MCODE_WEBSITE_ORIGIN}/download/latest/`;
/** 仅在显式传入 baseUrl 时使用（如自托管或回退 GitHub Releases 的公开仓库）。 */
export const GITHUB_RELEASES_LATEST_DOWNLOAD_URL =
  "https://github.com/MAXHONG/mcode/releases/latest/download/";

export function resolveGitHubReleaseChannelFile(
  platform: NodeJS.Platform = process.platform,
  arch = process.env["TEST_UPDATER_ARCH"] || process.arch,
): string {
  if (platform === "darwin") return "latest-mac.yml";
  if (platform === "linux") return arch === "x64" ? "latest-linux.yml" : `latest-linux-${arch}.yml`;
  return arch === "x64" ? "latest.yml" : `latest-${arch}.yml`;
}

export interface GitHubReleasesUpdateProviderOptions extends CustomPublishOptions {
  baseUrl?: string;
  /** 仅供测试替换；正式更新使用内置的 TRUSTED_UPDATE_PUBLIC_KEYS。 */
  trustedPublicKeys?: readonly string[];
}

export class GitHubReleasesUpdateProvider extends Provider<UpdateInfo> {
  private readonly baseUrl: URL;
  private readonly trustedPublicKeys: readonly string[];
  private readonly linuxExtensions: readonly string[] | null;

  constructor(
    options: GitHubReleasesUpdateProviderOptions,
    updater: AppUpdater,
    runtimeOptions: ProviderRuntimeOptions,
  ) {
    super(runtimeOptions);
    this.baseUrl = new URL(options.baseUrl?.trim() || MCODE_LATEST_DOWNLOAD_URL);
    this.trustedPublicKeys = options.trustedPublicKeys ?? TRUSTED_UPDATE_PUBLIC_KEYS;
    this.linuxExtensions = getLinuxUpdateExtensions(updater);
  }

  override get isUseMultipleRangeRequest(): boolean {
    return false;
  }

  override async getLatestVersion(): Promise<UpdateInfo> {
    const channelFile = resolveGitHubReleaseChannelFile();
    const channelUrl = new URL(channelFile, this.baseUrl);
    const raw = await this.httpRequest(channelUrl, { accept: MANIFEST_ACCEPT_HEADER });
    if (!raw) {
      throw new Error(`Empty update manifest: ${channelUrl.toString()}`);
    }
    // 安装包由清单里的 SHA-512 约束，清单本身由签名约束；必须先验签再解析和使用任何字段。
    const signed = checkUpdateManifestSignature(channelFile, raw, this.trustedPublicKeys);
    if (!signed.ok) {
      throw new Error(`Rejected update manifest ${channelUrl.toString()}: ${signed.reason}`);
    }
    const parsed = parseYaml(raw);
    if (!isRecord(parsed) || typeof parsed.version !== "string") {
      throw new Error(`Invalid update manifest: ${channelUrl.toString()}`);
    }
    return parsed as unknown as UpdateInfo;
  }

  override resolveFiles(updateInfo: UpdateInfo): ResolvedUpdateFileInfo[] {
    return resolveManifestFiles(updateInfo, this.baseUrl, this.linuxExtensions);
  }
}

export class ManifestUpdateProvider extends Provider<UpdateInfo> {
  private readonly options: ManifestUpdateProviderOptions;
  private readonly releasePlatform: string;
  private readonly linuxExtensions: readonly string[] | null;
  private readonly logger: AppUpdater["logger"];
  private resolveBaseUrl = new URL(DEFAULT_MCODE_ENDPOINT_ORIGIN);

  constructor(
    options: ManifestUpdateProviderOptions,
    updater: AppUpdater,
    runtimeOptions: ProviderRuntimeOptions,
  ) {
    super(runtimeOptions);
    this.options = options;
    this.logger = updater.logger;
    this.linuxExtensions = getLinuxUpdateExtensions(updater);
    this.releasePlatform = options.releasePlatform?.trim() || getElectronReleasePlatform();
    this.resolveBaseUrl = new URL(
      normalizeMcodeEndpointOrigin(options.endpointOrigin ?? DEFAULT_MCODE_ENDPOINT_ORIGIN),
    );
  }

  override get isUseMultipleRangeRequest(): boolean {
    return false;
  }

  override async getLatestVersion(): Promise<UpdateInfo> {
    const endpointOrigin = await this.resolveEndpointOrigin();
    const releaseChannel = await this.resolveReleaseChannel();
    const manifestUrl = buildElectronManifestUrl({
      endpointOrigin,
      manifestUrl: this.options.manifestUrl,
      platform: this.releasePlatform,
      deviceMid: this.options.deviceMid,
      channel: releaseChannel,
    });
    this.resolveBaseUrl = new URL("/", manifestUrl);
    const releaseChannelApiValue = mapReleaseChannelToApiValue(releaseChannel);
    // 更新器独立于业务 API 客户端，原先漏传登录凭据；每次读取当前 Token，避免换号或退出后复用旧值。
    // 只加到本次 manifest 请求，不设 updater 全局请求头，以免把登录凭据带到 CDN 下载。
    let authorization: string | null = null;
    try {
      authorization = toBearerAuthorization(await this.options.resolveMcodeJwtToken?.());
    } catch {
      // 登录凭据是可选信息；读取失败不能阻断更新恢复通道，也不能把异常中的凭据写入日志。
      this.logger?.warn(
        "[auto-update] credential read failed; checking manifest without authorization",
      );
    }

    const raw = await this.httpRequest(manifestUrl, {
      accept: MANIFEST_ACCEPT_HEADER,
      "X-Platform": this.releasePlatform,
      "X-Release-Channel": releaseChannelApiValue,
      ...(authorization ? { Authorization: authorization } : {}),
      ...(this.options.deviceMid?.trim() ? { "X-Device-Mid": this.options.deviceMid.trim() } : {}),
    });
    if (!raw) {
      throw new Error(`Empty electron update manifest: ${manifestUrl.toString()}`);
    }

    const parsed = parseYaml(raw);
    if (!isRecord(parsed) || typeof parsed.version !== "string") {
      throw new Error(`Invalid electron update manifest: ${manifestUrl.toString()}`);
    }

    return {
      ...(parsed as unknown as UpdateInfo),
      // Bugfix: preview/stable 切换时旧 manifest 请求可能晚于新请求返回。
      // electron-updater 的 update-available 事件默认不带请求通道，main 进程无法识别过期结果；
      // 这里把本次请求通道随 UpdateInfo 带回去，避免旧通道覆盖更新弹窗内容。
      mcodeReleaseChannel: releaseChannel,
    } as UpdateInfo;
  }

  override resolveFiles(updateInfo: UpdateInfo): ResolvedUpdateFileInfo[] {
    return resolveManifestFiles(updateInfo, this.resolveBaseUrl, this.linuxExtensions);
  }

  private async resolveEndpointOrigin(): Promise<string> {
    const resolved =
      (await this.options.resolveEndpointOrigin?.()) ??
      this.options.endpointOrigin ??
      DEFAULT_MCODE_ENDPOINT_ORIGIN;
    return normalizeMcodeEndpointOrigin(resolved);
  }

  private async resolveReleaseChannel(): Promise<ElectronReleaseChannel> {
    const resolved =
      (await this.options.resolveReleaseChannel?.()) ?? this.options.releaseChannel ?? "stable";
    return normalizeReleaseChannel(resolved);
  }
}
