import { createHash, randomUUID } from "node:crypto";
import { ConnectorError } from "@mcode/shared";
import { isObject, type JsonObject, optionalText } from "../shape.js";

/** 钉钉文字文档的内容树，官方叫 JSONML：[标签, 属性, ...子节点]。这里换成好改的样子，写回时再换回去。 */
export interface DocNode {
  tag: string;
  attrs: JsonObject;
  children: DocChild[];
}
export type DocChild = DocNode | string;

/** 正常文档只有几层；再深就是格式变了，不去递归。 */
const MAX_DEPTH = 100;

export function parseDocument(text: string): DocNode {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConnectorError("platform-changed");
  }
  return parseNode(value, 0);
}

export function parseNode(value: unknown, depth = 0): DocNode {
  if (!Array.isArray(value) || depth > MAX_DEPTH) throw new ConnectorError("platform-changed");
  const [tag, second] = value as unknown[];
  if (typeof tag !== "string") throw new ConnectorError("platform-changed");
  const attrs = isObject(second) ? second : null;
  return {
    tag,
    attrs: attrs ?? {},
    children: value
      .slice(attrs ? 2 : 1)
      .map((child) => (typeof child === "string" ? child : parseNode(child, depth + 1))),
  };
}

export function toJsonml({ tag, attrs, children }: DocNode): unknown[] {
  return [tag, attrs, ...children.map((child) => (isNode(child) ? toJsonml(child) : child))];
}

export function isNode(child: DocChild | undefined): child is DocNode {
  return typeof child === "object";
}

export function nodeId(node: DocNode): string | null {
  return optionalText(node.attrs, "uuid");
}

export function anyNode(node: DocNode, test: (node: DocNode) => boolean): boolean {
  return test(node) || node.children.some((child) => isNode(child) && anyNode(child, test));
}

/** 图片等地址带着会过期的签名，每次读到的都不一样。链接的 href 是用户写的内容，不在里面。 */
const SIGNED_KEYS = new Set(["src", "poster", "url", "imgURL", "resourceUrl"]);

/** 内容的摘要：键的顺序、空属性和签名不影响它，其余任何一处不同都会变。 */
export function digestOf(node: DocNode): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(toJsonml(node))))
    .digest("base64url");
}

function canonical(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (typeof value === "string") return SIGNED_KEYS.has(key) ? withoutQuery(value) : value;
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== null && item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([name, item]) => [name, canonical(item, name)]),
  );
}

const withoutQuery = (url: string) => url.replace(/[?#].*$/su, "");

/** 不看编号的内容摘要：整篇退回之后，平台可能给同样的内容换了编号。 */
export function contentDigest(node: DocNode): string {
  return digestOf(withoutIds(node));
}

function withoutIds(node: DocNode): DocNode {
  const { uuid: _uuid, ...attrs } = node.attrs;
  return {
    tag: node.tag,
    attrs,
    children: node.children.map((child) => (isNode(child) ? withoutIds(child) : child)),
  };
}

/** 写回以前读到的内容时，图片地址用现在的：以前的签名可能已经过期，写进去图片就打不开了。 */
export function withCurrentSources(node: DocNode, current: DocNode): DocNode {
  const sources = new Map<string, string>();
  mapSources(current, (url) => {
    sources.set(withoutQuery(url), url);
    return url;
  });
  return mapSources(node, (url) => sources.get(withoutQuery(url)) ?? url);
}

function mapSources(node: DocNode, change: (url: string) => string): DocNode {
  const visit = (value: unknown, key: string): unknown => {
    if (typeof value === "string") return SIGNED_KEYS.has(key) ? change(value) : value;
    if (Array.isArray(value)) return value.map((item) => visit(item, ""));
    if (!isObject(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name, visit(item, name)]),
    );
  };
  return {
    tag: node.tag,
    attrs: visit(node.attrs, "") as JsonObject,
    children: node.children.map((child) => (isNode(child) ? mapSources(child, change) : child)),
  };
}

/** 重建删掉的内容时全部换成新编号，和文档里现有的不会重复。 */
export function withNewIds(node: DocNode): DocNode {
  const { uuid, ...attrs } = node.attrs;
  return {
    tag: node.tag,
    attrs: uuid === undefined ? attrs : { ...attrs, uuid: newId() },
    children: node.children.map((child) => (isNode(child) ? withNewIds(child) : child)),
  };
}

export function newId(): string {
  return randomUUID().replaceAll("-", "");
}

/** 一段没有样式的文字，三层结构是官方规定的写法。 */
export function textSpan(text: string): DocNode {
  const leaf: DocNode = { tag: "span", attrs: { "data-type": "leaf" }, children: [text] };
  return { tag: "span", attrs: { "data-type": "text" }, children: [leaf] };
}
