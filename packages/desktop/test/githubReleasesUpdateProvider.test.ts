import { generateKeyPairSync, sign } from "node:crypto";
import { joinUpdateManifest, updateManifestPayload } from "@mcode/shared/update-signature";
import { DebUpdater, NsisUpdater } from "electron-updater";
import { describe, expect, it } from "vitest";
import {
  MCODE_LATEST_DOWNLOAD_URL,
  GitHubReleasesUpdateProvider,
  resolveGitHubReleaseChannelFile,
} from "@desktop/main/manifestUpdateProvider.js";

describe("Mcode website (GitHub Releases layout) update provider", () => {
  it("maps each platform/arch to the manifest file published by the release workflow", () => {
    expect(resolveGitHubReleaseChannelFile("win32", "x64")).toBe("latest.yml");
    expect(resolveGitHubReleaseChannelFile("win32", "arm64")).toBe("latest-arm64.yml");
    expect(resolveGitHubReleaseChannelFile("darwin", "arm64")).toBe("latest-mac.yml");
    expect(resolveGitHubReleaseChannelFile("darwin", "x64")).toBe("latest-mac.yml");
    expect(resolveGitHubReleaseChannelFile("linux", "x64")).toBe("latest-linux.yml");
    expect(resolveGitHubReleaseChannelFile("linux", "arm64")).toBe("latest-linux-arm64.yml");
  });

  it("resolves relative asset names against the Mcode website latest download URL", () => {
    const provider = new GitHubReleasesUpdateProvider(
      { provider: "custom" },
      Object.create(NsisUpdater.prototype),
      { platform: "win32", isUseMultipleRangeRequest: false, executor: {} as never },
    );
    const [file] = provider.resolveFiles({
      version: "3.15.2",
      releaseDate: "2026-10-15",
      files: [{ url: "Mcode-3.15.2-win-x64.exe", sha512: "x", size: 1 }],
    } as never);
    expect(file?.url.href).toBe(`${MCODE_LATEST_DOWNLOAD_URL}Mcode-3.15.2-win-x64.exe`);
    expect(file?.url.href).toBe("https://mcode.hjh.im/download/latest/Mcode-3.15.2-win-x64.exe");
  });

  it("keeps only the installer format matching the installed Linux package", () => {
    const provider = new GitHubReleasesUpdateProvider(
      { provider: "custom" },
      Object.create(DebUpdater.prototype),
      { platform: "linux", isUseMultipleRangeRequest: false, executor: {} as never },
    );
    const files = provider.resolveFiles({
      version: "3.15.2",
      releaseDate: "2026-10-15",
      files: ["AppImage", "deb", "rpm"].map((ext) => ({
        url: `Mcode-3.15.2-linux-amd64.${ext}`,
        sha512: ext,
      })),
    } as never);
    expect(files.map((f) => f.url.pathname.split("/").pop())).toEqual([
      "Mcode-3.15.2-linux-amd64.deb",
    ]);
  });
});

describe("update manifest signature", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const trusted = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const channelFile = resolveGitHubReleaseChannelFile();
  const manifest =
    "version: 9.9.9\nfiles:\n  - url: a.exe\n    sha512: x\npath: a.exe\nsha512: x\n";
  const signAs = (fileName: string, body: string) =>
    joinUpdateManifest(
      body,
      sign(null, updateManifestPayload(fileName, body), privateKey).toString("base64"),
    );
  const check = (raw: string, trustedPublicKeys: readonly string[]) =>
    new GitHubReleasesUpdateProvider(
      { provider: "custom", trustedPublicKeys },
      Object.create(NsisUpdater.prototype),
      {
        platform: "win32",
        isUseMultipleRangeRequest: false,
        executor: { request: async () => raw } as never,
      },
    ).getLatestVersion();

  it("accepts a manifest signed by a trusted key", async () => {
    await expect(check(signAs(channelFile, manifest), [trusted])).resolves.toMatchObject({
      version: "9.9.9",
      path: "a.exe",
    });
  });

  it("rejects missing, tampered and re-purposed signatures", async () => {
    await expect(check(manifest, [trusted])).rejects.toThrow(/missing update signature/);
    const tampered = signAs(channelFile, manifest).replaceAll("sha512: x", "sha512: y");
    await expect(check(tampered, [trusted])).rejects.toThrow(/does not match any trusted key/);
    // 签名行之后追加内容时，签名行不再位于末尾，整份清单按未签名处理。
    const appended = `${signAs(channelFile, manifest)}path: evil.exe\n`;
    await expect(check(appended, [trusted])).rejects.toThrow(/missing update signature/);
    const otherPlatform = signAs("latest-other.yml", manifest);
    await expect(check(otherPlatform, [trusted])).rejects.toThrow(/does not match/);
  });

  it("keeps updating before a public key is embedded", async () => {
    await expect(check(manifest, [])).resolves.toMatchObject({ version: "9.9.9" });
  });
});
