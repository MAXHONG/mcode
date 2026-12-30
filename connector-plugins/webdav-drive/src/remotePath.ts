/**
 * 文件在网盘里的位置，也是给 Mcode 的 remoteId：从用户填的地址算起，“/”是最上层，文件夹以“/”
 * 结尾。名字已经解码，只有“%”和不是 UTF-8 的字节保留成 %XX，因此和服务器上的名字一一对应。
 */
export type RemotePath = string;

export const ROOT: RemotePath = "/";

export function isFolder(path: RemotePath): boolean {
  return path.endsWith("/");
}

export function segmentsOf(path: RemotePath): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

export function parentOf(path: RemotePath): RemotePath {
  const parent = segmentsOf(path).slice(0, -1);
  return parent.length > 0 ? `/${parent.join("/")}/` : ROOT;
}

/** 给人看的名字；最上层没有名字。 */
export function nameOf(path: RemotePath): string {
  const segment = segmentsOf(path).at(-1) ?? "";
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** 服务器给出的一段地址 → 上面的写法。各家对哪些字符要编码不一致，先解码才能比较。 */
export function decodeSegment(encoded: string): string {
  try {
    return decodeURIComponent(encoded).replaceAll("%", "%25").replaceAll("/", "%2F");
  } catch {
    // 老服务器的 GBK 文件名等：留着原来的字节，只把普通字符还原。
    return encoded.replace(/%([0-9a-f]{2})/giu, (escape, hex: string) => {
      const code = Number.parseInt(hex, 16);
      const plain = code > 0x20 && code < 0x7f && code !== 0x25 && code !== 0x2f;
      return plain ? String.fromCharCode(code) : escape.toUpperCase();
    });
  }
}

function encodeSegment(segment: string): string {
  return segment
    .toWellFormed()
    .split(/(%[0-9A-F]{2})/u)
    .map((part, index) => (index % 2 === 1 ? part : encodeURIComponent(part)))
    .join("");
}

export function urlOf(base: string, path: RemotePath): string {
  const encoded = segmentsOf(path).map(encodeSegment).join("/");
  return `${base}${encoded}${encoded && isFolder(path) ? "/" : ""}`;
}

/**
 * 地址里的路径拆成段。不用 URL 解析：它会把“..”和“%2e%2e”自动折叠，看不出服务器原来给了什么。
 * 出现“.”“..”时返回 null，这种地址一律不用。
 */
export function pathSegments(address: string): string[] | null {
  const path = address
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/iu, "")
    .replace(/[?#].*$/su, "");
  const segments = path
    .split("/")
    .filter((segment) => segment !== "")
    .map(decodeSegment);
  return segments.some((segment) => segment === "." || segment === "..") ? null : segments;
}
