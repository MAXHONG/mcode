/**
 * Mcode 自己的插件市场（mcode-plugins）清单的签名规则（Ed25519）。规则见 docs/plugins/mcode-plugins-marketplace.md。
 *
 * 清单和插件包放在同一处存储里，清单里的 sha256 只能发现传输损坏。拿到存储写权限的人可以同时换包和
 * 哈希，所以要签清单本身；revision 随清单一起签名，避免有人换回仍带有效签名的旧清单。
 *
 * 发布脚本和客户端共用这一个文件。发布任务用 Node 直接运行 TypeScript、不安装依赖，因此这里只引用
 * Node 内置模块和 @mcode/shared 自己的子路径，并且只使用可直接擦除的类型语法。
 */
import {
  TRUSTED_UPDATE_PUBLIC_KEYS,
  checkSignature,
  type SignatureCheck,
} from "@mcode/shared/update-signature";

/** JSON.parse 得到的清单对象。 */
export type PluginMarketplaceDocument = Readonly<Record<string, unknown>>;

/** 清单要求立即停用的插件版本。 */
export interface PluginRevocation {
  name: string;
  /** "*" 表示全部版本。 */
  versions: string[] | "*";
  reason: { "zh-CN": string; "en-US": string };
}

/**
 * 键名按 UTF-16 码元递归排序的紧凑 JSON。直接拼字符串而不是重建对象：重建时数字样的键会被引擎提前，
 * "__proto__" 会丢失，未签名的内容就能混进来。
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

/** 待签名内容：用途前缀 + 去掉顶层 signature 的清单。前缀与更新清单不同，两边的签名不能互换。 */
export function pluginMarketplacePayload(document: PluginMarketplaceDocument): Buffer {
  const { signature: _signature, ...content } = document;
  return Buffer.from(`mcode-plugin-marketplace-v1\n${canonicalJson(content)}`, "utf8");
}

export function checkPluginMarketplaceSignature(
  document: PluginMarketplaceDocument,
  trustedKeys: readonly string[] = TRUSTED_UPDATE_PUBLIC_KEYS,
): SignatureCheck {
  return checkSignature(
    pluginMarketplacePayload(document),
    document.signature,
    trustedKeys,
    "plugin marketplace",
  );
}

/** 版次必须是正整数；其他写法返回 null，调用方按不合格的清单处理。 */
export function readPluginMarketplaceRevision(document: PluginMarketplaceDocument): number | null {
  const { revision } = document;
  return Number.isSafeInteger(revision) && (revision as number) > 0 ? (revision as number) : null;
}

/**
 * 读 revoked 名单。只能传签名校验过的清单。
 * 名单是用来停用插件的，写错一处不能让其他条目失效：只跳过没有名字或没有版本的条目，缺的说明留空。
 */
export function readPluginRevocations(document: PluginMarketplaceDocument): PluginRevocation[] {
  if (!Array.isArray(document.revoked)) return [];
  return document.revoked.flatMap((item: unknown): PluginRevocation[] => {
    if (!isRecord(item) || typeof item.name !== "string" || item.name.length === 0) return [];
    const versions =
      item.versions === "*"
        ? "*"
        : Array.isArray(item.versions)
          ? item.versions.filter((version): version is string => typeof version === "string")
          : [];
    if (versions.length === 0) return [];
    const reason = isRecord(item.reason) ? item.reason : {};
    const text = (locale: string) =>
      typeof reason[locale] === "string" ? (reason[locale] as string) : "";
    return [
      {
        name: item.name,
        versions,
        reason: { "zh-CN": text("zh-CN"), "en-US": text("en-US") },
      },
    ];
  });
}

/** 这个版本是否在停用名单里；返回第一条命中的，用来说明原因。 */
export function findPluginRevocation(
  revocations: readonly PluginRevocation[],
  name: string,
  version: string,
): PluginRevocation | undefined {
  return revocations.find(
    (item) => item.name === name && (item.versions === "*" || item.versions.includes(version)),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
