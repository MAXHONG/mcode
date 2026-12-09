#!/usr/bin/env node
/**
 * 编译并暂存 Mcode 原生 Rust Computer Use 守护进程（mcode-cua-daemon）。
 *
 * 用法：
 *   node packages/mcode-cua/scripts/build-native-daemon.mjs [--os mac|win|linux|darwin|win32] [--arch arm64|x64]
 *
 * 输出：
 *   packages/mcode-cua/bin/<node-platform>-<arch>/mcode-cua-daemon[.exe]
 */

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(SCRIPT_DIR, "..");
const NATIVE_DIR = join(PKG_ROOT, "native");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--os" && argv[i + 1]) args.os = argv[++i];
    else if (token === "--arch" && argv[i + 1]) args.arch = argv[++i];
    else if (token === "--target" && argv[i + 1]) args.target = argv[++i];
  }
  return args;
}

function normalizeNodePlatform(raw) {
  if (!raw) return process.platform;
  const s = raw.toLowerCase();
  if (s === "mac" || s === "darwin" || s === "macos") return "darwin";
  if (s === "win" || s === "win32" || s === "windows") return "win32";
  if (s === "linux") return "linux";
  return s;
}

function resolveRustTarget(platform, arch, explicitTarget) {
  if (explicitTarget) return explicitTarget;
  // 本机原生构建时不强制传 --target，避免需要额外 rustup target add
  if (platform === process.platform && arch === process.arch) {
    return undefined;
  }
  const key = `${platform}-${arch}`;
  const map = {
    "darwin-arm64": "aarch64-apple-darwin",
    "darwin-x64": "x86_64-apple-darwin",
    "win32-x64": "x86_64-pc-windows-msvc",
    "win32-arm64": "aarch64-pc-windows-msvc",
    "linux-x64": "x86_64-unknown-linux-gnu",
    "linux-arm64": "aarch64-unknown-linux-gnu",
  };
  return map[key];
}

const parsed = parseArgs(process.argv.slice(2));
const platform = normalizeNodePlatform(parsed.os ?? process.env.MCODE_TARGET_OS);
const arch = (parsed.arch ?? process.env.MCODE_TARGET_ARCH ?? process.arch).toLowerCase();
const rustTarget = resolveRustTarget(platform, arch, parsed.target);
const binName = platform === "win32" ? "mcode-cua-daemon.exe" : "mcode-cua-daemon";

const env = { ...process.env };
const cargoBinDir = join(process.env.HOME || process.env.USERPROFILE || "", ".cargo", "bin");
if (cargoBinDir && existsSync(cargoBinDir)) {
  const sep = process.platform === "win32" ? ";" : ":";
  env.PATH = `${cargoBinDir}${sep}${env.PATH || ""}`;
}

const cargoArgs = ["build", "--release", "--manifest-path", join(NATIVE_DIR, "Cargo.toml")];
if (rustTarget) {
  cargoArgs.push("--target", rustTarget);
}

console.log(`[build-native-daemon] Building ${binName} for ${platform}-${arch}${rustTarget ? ` (${rustTarget})` : ""}...`);
execFileSync("cargo", cargoArgs, { stdio: "inherit", env });

const builtPath = rustTarget
  ? join(NATIVE_DIR, "target", rustTarget, "release", binName)
  : join(NATIVE_DIR, "target", "release", binName);

if (!existsSync(builtPath)) {
  throw new Error(`Expected built native daemon not found at ${builtPath}`);
}

const destDir = join(PKG_ROOT, "bin", `${platform}-${arch}`);
mkdirSync(destDir, { recursive: true });
const destPath = join(destDir, binName);
copyFileSync(builtPath, destPath);
if (platform !== "win32") {
  chmodSync(destPath, 0o755);
}

const sizeMb = (statSync(destPath).size / (1024 * 1024)).toFixed(2);
console.log(`[build-native-daemon] Staged ${destPath} (${sizeMb} MiB)`);
