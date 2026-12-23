import { LibraryError } from "@mcode/shared";
import { SaxesParser } from "saxes";
import { usefulTitle } from "../documentTitle.js";
import type { ZipPackage } from "./zipPackage.js";

export type XmlAttributes = Record<string, string>;

export interface XmlVisitor {
  /** name 不带命名空间前缀；返回 "stop" 表示后面的内容不用再读。 */
  open(name: string, attributes: XmlAttributes): void | "stop";
  close?(name: string): void;
  text?(text: string): void;
}

interface RawVisitor {
  open(name: string, attributes: XmlAttributes): void | "stop";
  close(name: string): void;
  text(text: string): void;
}

function xmlEncoding(firstChunk: Uint8Array): string {
  if (firstChunk[0] === 0xff && firstChunk[1] === 0xfe) return "utf-16le";
  return firstChunk[0] === 0xfe && firstChunk[1] === 0xff ? "utf-16be" : "utf-8";
}

/** 边解压边解析。返回部件是否存在。 */
async function streamXml(zip: ZipPackage, part: string, visitor: RawVisitor): Promise<boolean> {
  const chunks = zip.read(part);
  if (!chunks) return false;
  const parser = new SaxesParser<{ xmlns: false; position: false }>({
    xmlns: false,
    position: false,
  });
  let stopped = false;
  parser.on("doctype", () => {
    // Office 文件不需要 DTD；出现时只可能是实体攻击或损坏。
    throw new LibraryError("file-corrupt");
  });
  parser.on("opentag", (tag) => {
    if (!stopped) stopped = visitor.open(tag.name, tag.attributes) === "stop";
  });
  parser.on("closetag", (tag) => {
    if (!stopped) visitor.close(tag.name);
  });
  const onText = (text: string) => {
    if (!stopped) visitor.text(text);
  };
  parser.on("text", onText);
  parser.on("cdata", onText);
  let decoder: TextDecoder | null = null;
  for await (const chunk of chunks) {
    decoder ??= new TextDecoder(xmlEncoding(chunk));
    parser.write(decoder.decode(chunk, { stream: true }));
    if (stopped) return true;
  }
  parser.close();
  return true;
}

export function localName(name: string): string {
  return name.slice(name.indexOf(":") + 1);
}

/** 流式读取一个部件，标签只看本地名；用于工作表这类体量大、命名空间单一的部件。 */
export function visitXml(zip: ZipPackage, part: string, visitor: XmlVisitor): Promise<boolean> {
  return streamXml(zip, part, {
    open: (name, attributes) => visitor.open(localName(name), attributes),
    close: (name) => visitor.close?.(localName(name)),
    text: (text) => visitor.text?.(text),
  });
}

/** OOXML 没有混合内容，文字集中放在 text 里即可。 */
export interface XmlNode {
  name: string;
  attributes: XmlAttributes;
  children: XmlNode[];
  text: string;
}

/** 不同软件会给 Word 命名空间换前缀，统一成 w:、mc:，其余前缀保持原样。 */
const CANONICAL_PREFIX: Readonly<Record<string, string>> = {
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main": "w:",
  "http://purl.oclc.org/ooxml/wordprocessingml/main": "w:",
  "http://schemas.openxmlformats.org/markup-compatibility/2006": "mc:",
};

/** 读成树时要丢掉的内容；一份文档的格式标记比文字多得多，不能都放进内存。 */
export interface XmlFilter {
  /** 连同子元素一起丢掉。 */
  skipped: ReadonlySet<string>;
  /** 这些元素里只保留列出的子元素；一个都没有时，元素本身也丢掉。 */
  only: Readonly<Record<string, ReadonlySet<string>>>;
}

/** 读成树，丢掉 filter 指定的内容；部件不存在时返回 null。 */
export async function readXmlTree(
  zip: ZipPackage,
  part: string,
  filter: XmlFilter = { skipped: new Set(), only: {} },
): Promise<XmlNode | null> {
  const prefixes = new Map<string, string>();
  const root: XmlNode = { name: "", attributes: {}, children: [], text: "" };
  const stack = [root];
  let skipDepth = 0;
  const canonical = (name: string) => {
    const colon = name.indexOf(":");
    const prefix = prefixes.get(name.slice(0, Math.max(0, colon)));
    return prefix === undefined ? name : prefix + name.slice(colon + 1);
  };
  const found = await streamXml(zip, part, {
    open(rawName, attributes) {
      for (const [name, value] of Object.entries(attributes)) {
        const known = CANONICAL_PREFIX[value];
        if (known && name.startsWith("xmlns")) prefixes.set(name.slice(6), known);
      }
      const name = canonical(rawName);
      const kept = filter.only[stack.at(-1)!.name];
      if (skipDepth > 0 || filter.skipped.has(name) || (kept && !kept.has(name))) {
        skipDepth += 1;
        return;
      }
      const node: XmlNode = { name, attributes: {}, children: [], text: "" };
      for (const [key, value] of Object.entries(attributes)) {
        // 修订标识占属性的大半，且对内容没有意义。
        if (!key.includes(":rsid") && !key.startsWith("xmlns")) {
          node.attributes[canonical(key)] = value;
        }
      }
      stack.at(-1)!.children.push(node);
      stack.push(node);
    },
    close() {
      if (skipDepth > 0) {
        skipDepth -= 1;
        return;
      }
      const node = stack.pop()!;
      if (filter.only[node.name] && node.children.length === 0) stack.at(-1)?.children.pop();
    },
    text(text) {
      if (skipDepth === 0) stack.at(-1)!.text += text;
    },
  });
  return found ? (root.children[0] ?? null) : null;
}

/** `<w:strike/>`、`<w:strike w:val="true"/>` 都是开启。 */
export function isOn(node: XmlNode | undefined): boolean {
  return node !== undefined && !/^(?:0|false|off)$/iu.test(node.attributes["w:val"] ?? "");
}

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((item) => item.name === name);
}

/** 子元素的 w:val；`<w:b/>` 这类没有值的元素返回 undefined。 */
export function childValue(node: XmlNode | undefined, name: string): string | undefined {
  return child(node, name)?.attributes["w:val"];
}

export interface Relationship {
  /** 包内路径。 */
  target: string;
  type: string;
}

function resolveTarget(part: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const segments = part.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment !== ".") segments.push(segment);
  }
  return segments.join("/");
}

/** 读取部件的关系表；part 为空字符串时读取整个包的入口关系。 */
export async function readRelationships(
  zip: ZipPackage,
  part: string,
): Promise<Map<string, Relationship>> {
  const slash = part.lastIndexOf("/") + 1;
  const relationships = new Map<string, Relationship>();
  await visitXml(zip, `${part.slice(0, slash)}_rels/${part.slice(slash)}.rels`, {
    open(name, attributes) {
      const { Id: id, Target: target, Type: type, TargetMode: mode } = attributes;
      if (name !== "Relationship" || !id || !target || mode === "External") return;
      relationships.set(id, { target: resolveTarget(part, target), type: type ?? "" });
    },
  });
  return relationships;
}

export async function readCoreTitle(zip: ZipPackage): Promise<string | null> {
  const core = await readXmlTree(zip, "docProps/core.xml");
  const title = core?.children.find((node) => localName(node.name) === "title");
  return usefulTitle(title?.text);
}
