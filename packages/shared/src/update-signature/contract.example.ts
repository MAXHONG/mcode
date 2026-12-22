import { checkReleaseManifestSignature, checkUpdateManifestSignature } from "./contract.js";

const trustedKeys = ["MCowBQYDK2VwAyEAZOeqaUxm+oFlZ5mfgQFNY6s9ZRhqpefSLowJdmNBS0w="];

// 桌面端：对清单原文校验，缺少签名时拒绝。
export const unsignedDesktopManifest = checkUpdateManifestSignature(
  "latest.yml",
  "version: 9.9.9\n",
  trustedKeys,
);

// 自建更新源没有官方私钥，不要求签名。
export const selfHostedRelease = checkReleaseManifestSignature(
  "https://downloads.example.com/mcode",
  { version: "9.9.9", tarball: "mcode-9.9.9.tar.gz", sha256: "0".repeat(64) },
  undefined,
  trustedKeys,
);
