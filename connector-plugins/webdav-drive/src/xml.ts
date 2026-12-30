import { ConnectorError } from "@mcode-dev/connector-sdk";

/**
 * 只够读 WebDAV 回应的 XML 解析。内容来自外部服务器：出现 DOCTYPE 就拒绝，因此没有自定义实体，
 * 也就没有实体展开；层数、元素个数和文字长度有上限，内存不会被撑爆。写得不对一律当作平台接口
 * 变了，不猜。
 */
export interface XmlElement {
  /** “命名空间 本地名”，例如“DAV: href”；前缀各家不同，不能用来比较。 */
  name: string;
  children: XmlElement[];
  text: string;
}

const MAX_DEPTH = 32;
const MAX_ELEMENTS = 1_000_000;
/** 两个标签之间的文字。WebDAV 的地址、etag 都很短。 */
const MAX_TEXT_CHARS = 1_000_000;
/** 从一个“<”开始的记号：注释、CDATA、处理指令、标签。 */
const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<(\/?)([^\s<>/!?][^\s<>/]*)((?:\s+[^\s<>=/]+\s*=\s*(?:"[^"<]*"|'[^'<]*')){0,100})\s*(\/?)>/uy;
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";

interface OpenElement {
  tag: string;
  element: XmlElement;
  namespaces: ReadonlyMap<string, string>;
}

export function parseXml(source: string): XmlElement {
  const root: XmlElement = { name: "", children: [], text: "" };
  const stack: OpenElement[] = [
    { tag: "", element: root, namespaces: new Map([["xml", XML_NAMESPACE]]) },
  ];
  let elements = 0;
  let position = source.startsWith("\uFEFF") ? 1 : 0;

  while (position < source.length) {
    const parent = stack.at(-1) as OpenElement;
    const next = source.indexOf("<", position);
    const end = next === -1 ? source.length : next;
    if (end - position > MAX_TEXT_CHARS) throw malformed();
    parent.element.text += unescapeXml(source.slice(position, end));
    if (next === -1) break;
    // 从这个“<”起认不出记号就立即停：DOCTYPE、没写完的标签都会走到这里，也不会反复回头找。
    TOKEN.lastIndex = next;
    const token = TOKEN.exec(source);
    if (!token) throw malformed();
    position = TOKEN.lastIndex;
    const [, cdata, closing, tag, attributes = "", selfClosing] = token;
    if (cdata !== undefined) parent.element.text += cdata;
    if (tag === undefined) continue;
    if (closing) {
      if (parent.tag !== tag || stack.length === 1) throw malformed();
      stack.pop();
      continue;
    }
    if (++elements > MAX_ELEMENTS || stack.length > MAX_DEPTH) throw malformed();
    const namespaces = readNamespaces(parent.namespaces, attributes);
    const element = { name: qualifiedName(tag, namespaces), children: [], text: "" };
    parent.element.children.push(element);
    if (!selfClosing) stack.push({ tag, element, namespaces });
  }
  const [document] = root.children;
  if (stack.length !== 1 || !document || root.children.length !== 1 || root.text.trim())
    throw malformed();
  return document;
}

function readNamespaces(
  inherited: ReadonlyMap<string, string>,
  attributes: string,
): ReadonlyMap<string, string> {
  if (!attributes.includes("xmlns")) return inherited;
  const namespaces = new Map(inherited);
  for (const [, name = "", double, single] of attributes.matchAll(ATTRIBUTE)) {
    if (name !== "xmlns" && !name.startsWith("xmlns:")) continue;
    namespaces.set(name.slice(6), unescapeXml(double ?? single ?? ""));
  }
  return namespaces;
}

function qualifiedName(tag: string, namespaces: ReadonlyMap<string, string>): string {
  const colon = tag.indexOf(":");
  const prefix = colon === -1 ? "" : tag.slice(0, colon);
  const namespace = namespaces.get(prefix);
  if (prefix && namespace === undefined) throw malformed();
  return `${namespace ?? ""} ${tag.slice(colon + 1)}`;
}

const NAMED: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

function unescapeXml(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&([^;&]{0,10});?/gu, (whole, body: string) => {
    const named = Object.hasOwn(NAMED, body) ? NAMED[body] : undefined;
    if (named !== undefined && whole.endsWith(";")) return named;
    const [, hex, decimal] = /^#(?:x([0-9a-f]{1,6})|(\d{1,7}))$/iu.exec(body) ?? [];
    const code = hex ? Number.parseInt(hex, 16) : decimal ? Number(decimal) : -1;
    if (code <= 0 || code > 0x10_ff_ff || !whole.endsWith(";")) throw malformed();
    return String.fromCodePoint(code);
  });
}

function malformed(): ConnectorError {
  return new ConnectorError("platform-changed");
}

export function childrenOf(element: XmlElement, name: string): XmlElement[] {
  return element.children.filter((child) => child.name === name);
}

export function childOf(element: XmlElement | undefined, name: string): XmlElement | undefined {
  return element?.children.find((child) => child.name === name);
}
