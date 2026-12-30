/**
 * 上架插件的内容规则。构建后检查一次目录，发布前对 zip 里的内容再检查一次。
 * 规则说明见 docs/plugins/connector-marketplace-publishing.md。只使用 Node 内置模块。
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** 官网只响应这个格式的名称（mcode-web 的 src/plugins.ts）。 */
export const PLUGIN_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
/** 只发正式版本：市场只有一个渠道，商店按大小比较判断有没有更新。 */
export const PLUGIN_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

const MAX_FILES = 200;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_ICON_BYTES = 256 * 1024;

/** 和命令行、桌面读清单的顺序一致。 */
const MANIFEST_PATHS = [
  ".zcode-plugin/plugin.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
];
const MANIFEST_KEYS = new Set([
  "name",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "connectors",
]);
/** 命令行会自动加载这些位置的内容。商店只告诉用户“这是连接器”，不能夹带别的能力。 */
const OTHER_COMPONENTS = new Set([
  ".mcp.json",
  "agents",
  "commands",
  "hooks",
  "hooks.json",
  "skill.md",
  "skills",
]);

const PATH_PART = /^[A-Za-z0-9._-]*[A-Za-z0-9_-]$/;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const NATIVE_FILE = /\.(?:node|dll|dylib|exe|so(?:\.[\d.]+)?)$/i;
const NATIVE_MAGIC = new Set([
  "7f454c46", // ELF
  "cffaedfe", // Mach-O
  "cefaedfe",
  "cafebabe", // Mach-O 多架构
]);
const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex");

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim().length > 0;

/** 读出目录里的全部文件。只收普通文件：符号链接会把插件目录以外的内容带进来，客户端也拒绝它。 */
export async function readPluginDirectory(root) {
  const files = new Map();
  let total = 0;
  async function visit(relative) {
    const names = await readdir(join(root, relative));
    for (const name of names) {
      const path = relative ? `${relative}/${name}` : name;
      if (name === "node_modules")
        throw new Error(`${path}：依赖要打包进 .mjs，不能带 node_modules`);
      const info = await lstat(join(root, path));
      if (info.isDirectory()) {
        await visit(path);
        continue;
      }
      if (!info.isFile()) throw new Error(`${path}：只能是普通文件，不能是符号链接`);
      total += info.size;
      checkSize(path, info.size, files.size + 1, total);
      files.set(path, await readFile(join(root, path)));
    }
  }
  await visit("");
  return files;
}

function checkSize(path, size, count, total) {
  if (size > MAX_FILE_BYTES) throw new Error(`${path}：单个文件不能超过 10 MB`);
  if (count > MAX_FILES) throw new Error(`文件不能超过 ${MAX_FILES} 个`);
  if (total > MAX_TOTAL_BYTES) throw new Error("插件总大小不能超过 20 MB");
}

function checkPaths(files) {
  const seen = new Set();
  let total = 0;
  for (const [path, data] of files) {
    const parts = path.split("/");
    if (!parts.every((part) => PATH_PART.test(part) && !WINDOWS_RESERVED.test(part))) {
      throw new Error(`${path}：文件名只能用英文字母、数字、点、下划线和短横线`);
    }
    if (parts.includes("node_modules")) throw new Error(`${path}：不能带 node_modules`);
    if (seen.has(path.toLowerCase())) throw new Error(`${path}：有只差大小写的同名文件`);
    seen.add(path.toLowerCase());
    if (OTHER_COMPONENTS.has(parts[0].toLowerCase())) {
      throw new Error(`${path}：这个市场只收连接器，不能夹带技能、命令、钩子或 MCP 服务`);
    }
    if (
      NATIVE_FILE.test(path) ||
      NATIVE_MAGIC.has(data.toString("hex", 0, 4)) ||
      data.toString("latin1", 0, 2) === "MZ"
    ) {
      throw new Error(`${path}：不能带原生模块或可执行文件`);
    }
    total += data.length;
    checkSize(path, data.length, seen.size, total);
  }
}

function readManifest(files) {
  const paths = MANIFEST_PATHS.filter((path) => files.has(path));
  if (paths.length !== 1) {
    throw new Error(`要有且只有一份插件清单，推荐放在 ${MANIFEST_PATHS[0]}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(files.get(paths[0]).toString("utf8"));
  } catch {
    throw new Error(`${paths[0]} 不是有效的 JSON`);
  }
  if (!isRecord(manifest)) throw new Error(`${paths[0]} 必须是一个对象`);
  const unknown = Object.keys(manifest).filter((key) => !MANIFEST_KEYS.has(key));
  if (unknown.length > 0) throw new Error(`${paths[0]} 有不支持的字段：${unknown.join(", ")}`);
  return manifest;
}

/** 每个连接器一个 .mjs；其他脚本不会被运行，出现就说明没有打包成单文件。 */
function checkEntries(files, connectors) {
  if (!Array.isArray(connectors) || connectors.length === 0 || connectors.length > 8) {
    throw new Error("connectors 要有 1 到 8 个");
  }
  const entries = new Set();
  for (const connector of connectors) {
    const main = isRecord(connector) ? connector.main : undefined;
    if (typeof main !== "string" || !main.endsWith(".mjs") || !files.has(main)) {
      throw new Error("每个连接器的 main 都要指向插件目录里的一个 .mjs 文件");
    }
    entries.add(main);
  }
  for (const path of files.keys()) {
    if (/\.[cm]?[jt]sx?$/i.test(path) && !entries.has(path)) {
      throw new Error(`${path}：连接器要打包成一个 .mjs，不能带其他脚本`);
    }
  }
  return [...entries];
}

function checkIcon(icon) {
  const width = icon.length > 24 && icon.subarray(0, 8).equals(PNG_MAGIC) && icon.readUInt32BE(16);
  if (!width || width !== icon.readUInt32BE(20) || width < 64 || width > 1024) {
    throw new Error("icon.png 要是 64 到 1024 像素的正方形 PNG");
  }
  if (icon.length > MAX_ICON_BYTES) throw new Error("icon.png 不能超过 256 KB");
}

function readAuthor(value) {
  const { name, url } = isRecord(value) ? value : { name: value };
  if (!isText(name)) throw new Error("清单里要写 author，用户靠它判断要不要信任这个插件");
  checkLink("author.url", url);
  return { name, ...(url ? { url } : {}) };
}

function checkLink(field, value) {
  if (value === undefined) return;
  if (typeof value !== "string" || !URL.canParse(value) || !value.startsWith("https://")) {
    throw new Error(`清单里的 ${field} 要是 https:// 开头的网址`);
  }
}

/** 检查一个插件的全部文件，返回打包和生成市场条目要用的信息。 */
export function checkPluginFiles(name, files) {
  if (!PLUGIN_NAME.test(name))
    throw new Error("插件名只能用小写字母、数字和短横线，最多 64 个字符");
  checkPaths(files);
  const manifest = readManifest(files);
  if (manifest.name !== name) throw new Error(`清单里的 name 要和目录名 ${name} 相同`);
  if (typeof manifest.version !== "string" || !PLUGIN_VERSION.test(manifest.version)) {
    throw new Error("清单里的 version 要写成 1.2.3 这样的正式版本号");
  }
  const author = readAuthor(manifest.author);
  checkLink("homepage", manifest.homepage);
  const entries = checkEntries(files, manifest.connectors);
  const icon = files.get("icon.png") ?? null;
  if (icon) checkIcon(icon);
  return { name, version: manifest.version, author, homepage: manifest.homepage, entries, icon };
}
