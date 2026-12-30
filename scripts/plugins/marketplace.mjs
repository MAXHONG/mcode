/**
 * 插件市场清单：读 connector-plugins/catalog.json，生成、签名和复核 marketplace.json。
 * 验签规则和客户端是同一份代码；字段说明见 docs/plugins/connector-marketplace-publishing.md。
 */
import { sign } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  checkPluginMarketplaceSignature,
  findPluginRevocation,
  pluginMarketplacePayload,
  readPluginMarketplaceRevision,
  readPluginRevocations,
} from "../../packages/shared/src/plugin-marketplace-signature/index.ts";
import {
  MCODE_PLUGINS_MARKETPLACE_ID,
  MCODE_PLUGINS_MARKETPLACE_URL,
} from "../../packages/shared/src/plugin-marketplaces.ts";
import { PLUGIN_NAME, PLUGIN_VERSION } from "./plugin-files.mjs";

/** 官网按存储里的键原样提供文件（mcode-web 的 src/plugins.ts），所以网址就是“域名 + 键”。 */
export const publicUrl = (key) => new URL(`/${key}`, MCODE_PLUGINS_MARKETPLACE_URL).href;
export const MANIFEST_KEY = "plugins/marketplace.json";
export const packageKey = (name, version) => `plugins/packages/${name}/${version}/plugin.zip`;
export const iconKey = (name, version) => `plugins/assets/${name}/${version}/icon.png`;

/** 商店已有的分类（packages/ui/src/settings/pluginStoreListing.ts）。 */
const CATEGORIES = [
  "developer-tools",
  "productivity",
  "utilities",
  "legal",
  "template",
  "finance",
  "other",
];
const PUBLISHER_TYPES = ["official", "community"];

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim().length > 0;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);

function requireKeys(value, keys, where) {
  if (!isRecord(value)) throw new Error(`${where} 必须是一个对象`);
  const missing = keys.filter((key) => !(key in value));
  const unknown = Object.keys(value).filter((key) => !keys.includes(key));
  if (missing.length > 0) throw new Error(`${where} 缺少 ${missing.join(", ")}`);
  if (unknown.length > 0) throw new Error(`${where} 有不认识的字段：${unknown.join(", ")}`);
}

function requireText(value, where) {
  requireKeys(value, ["zh-CN", "en-US"], where);
  if (!isText(value["zh-CN"]) || !isText(value["en-US"])) {
    throw new Error(`${where} 要同时写中文和英文`);
  }
}

/** 解析并严格检查 catalog.json：客户端会跳过写错的停用条目，所以错误必须在发布前拦下。 */
export function parseCatalog(text) {
  let catalog;
  try {
    catalog = JSON.parse(text);
  } catch {
    throw new Error("catalog.json 不是有效的 JSON");
  }
  requireKeys(catalog, ["minRevision", "plugins", "delisted", "revoked"], "catalog.json");
  if (!Number.isSafeInteger(catalog.minRevision) || catalog.minRevision < 1) {
    throw new Error("catalog.json 的 minRevision 必须是正整数");
  }
  if (!isRecord(catalog.plugins)) throw new Error("catalog.json 的 plugins 必须是一个对象");
  for (const [name, listing] of Object.entries(catalog.plugins)) {
    const where = `catalog.json 的 ${name}`;
    if (!PLUGIN_NAME.test(name)) throw new Error(`${where}：插件名不合法`);
    requireKeys(listing, ["displayName", "description", "category", "publisherType"], where);
    requireText(listing.displayName, `${where}.displayName`);
    requireText(listing.description, `${where}.description`);
    if (!CATEGORIES.includes(listing.category)) {
      throw new Error(`${where}.category 只能是 ${CATEGORIES.join("、")}`);
    }
    if (!PUBLISHER_TYPES.includes(listing.publisherType)) {
      throw new Error(`${where}.publisherType 只能是 ${PUBLISHER_TYPES.join("、")}`);
    }
  }
  if (!Array.isArray(catalog.delisted) || !catalog.delisted.every((n) => matches(PLUGIN_NAME, n))) {
    throw new Error("catalog.json 的 delisted 必须是插件名列表");
  }
  const both = catalog.delisted.find((name) => Object.hasOwn(catalog.plugins, name));
  if (both) throw new Error(`${both} 不能同时上架和下架`);
  if (!Array.isArray(catalog.revoked)) throw new Error("catalog.json 的 revoked 必须是列表");
  for (const [index, item] of catalog.revoked.entries()) {
    const where = `catalog.json 的 revoked[${index}]`;
    requireKeys(item, ["name", "versions", "reason"], where);
    requireText(item.reason, `${where}.reason`);
    const versions = Array.isArray(item.versions) ? item.versions : [];
    if (
      !matches(PLUGIN_NAME, item.name) ||
      (item.versions !== "*" &&
        (versions.length === 0 || !versions.every((v) => matches(PLUGIN_VERSION, v))))
    ) {
      throw new Error(`${where} 要写插件名，versions 写成 ["1.0.0"] 或 "*"`);
    }
    // 名字写错的话停用不会生效，而这时往往最着急，不会有人注意到。
    if (!Object.hasOwn(catalog.plugins, item.name) && !catalog.delisted.includes(item.name)) {
      throw new Error(`${where}：${item.name} 既没有上架也没有下架，检查名字`);
    }
  }
  return catalog;
}

/** packages 是 publish.mjs 从 zip 里读出的插件；市场里的内容以包里的清单为准。 */
export function buildMarketplace(catalog, packages, revision) {
  const plugins = packages.map(({ name, version, author, homepage, icon, sha256 }) => {
    const listing = catalog.plugins[name];
    return {
      name,
      version,
      displayName: listing.displayName["en-US"],
      displayName_i18n: listing.displayName,
      description: listing.description["en-US"],
      description_i18n: listing.description,
      category: listing.category,
      publisherType: listing.publisherType,
      author,
      ...(homepage ? { homepage } : {}),
      ...(icon ? { icon: publicUrl(iconKey(name, version)) } : {}),
      componentTypes: ["connector"],
      source: {
        source: "url",
        type: "zip",
        url: publicUrl(packageKey(name, version)),
        sha256,
        path: name,
      },
    };
  });
  return {
    name: MCODE_PLUGINS_MARKETPLACE_ID,
    description: "Connectors for Mcode, built from the Mcode repository.",
    revision,
    plugins,
    revoked: catalog.revoked,
  };
}

/** 返回要上传的文件内容。同样的清单和钥匙永远得到同样的字节（Ed25519 签名是确定的）。 */
export function signMarketplace(document, privateKey) {
  const signature = sign(null, pluginMarketplacePayload(document), privateKey).toString("base64");
  return `${JSON.stringify({ ...document, signature }, null, 2)}\n`;
}

/** 用客户端的规则校验清单原文，返回解析结果；不合格就抛错。 */
export function readSignedMarketplace(text, trustedKeys) {
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    throw new Error("清单不是有效的 JSON");
  }
  if (!isRecord(document) || document.name !== MCODE_PLUGINS_MARKETPLACE_ID) {
    throw new Error("不是 mcode-plugins 的清单");
  }
  const checked = checkPluginMarketplaceSignature(document, trustedKeys);
  if (!checked.ok) throw new Error(`清单签名无效（${checked.reason}）`);
  const revision = readPluginMarketplaceRevision(document);
  if (revision === null) throw new Error("清单的版次不是正整数");
  return { document, revision, revocations: readPluginRevocations(document) };
}

/** 签完再按客户端的方式读一遍：停用名单一条都不能被跳过，也不能上架一个已停用的版本。 */
export function reviewMarketplace(text, catalog, trustedKeys) {
  const { document, revision, revocations } = readSignedMarketplace(text, trustedKeys);
  if (!isDeepStrictEqual(revocations, catalog.revoked)) {
    throw new Error("客户端读到的停用名单和 catalog.json 不一致");
  }
  for (const { name, version } of document.plugins) {
    if (findPluginRevocation(revocations, name, version)) {
      throw new Error(`${name} ${version} 在停用名单里，不能同时上架；请升版本号或下架`);
    }
  }
  return { document, revision };
}
