import { child, childValue, type XmlNode } from "./xml.js";

export interface NumberingRef {
  numId: string | null;
  level: number | null;
}

interface DocxStyle {
  id: string;
  name: string;
  basedOn: string | null;
  outline: number | null;
  numbering: NumberingRef | null;
}

export interface ParagraphStyle {
  /** 1–9；正文为 null。 */
  heading: number | null;
  isTitle: boolean;
  /** 自动目录里的条目，内容与正文标题重复。 */
  isTableOfContents: boolean;
  isList: boolean;
  numbering: NumberingRef | null;
  /** 自身样式及其上级，供编号定义按样式查级别。 */
  styleIds: string[];
}

const CHINESE_LEVELS = "一二三四五六七八九";

function outlineLevel(properties: XmlNode | undefined): number | null {
  const value = childValue(properties, "w:outlineLvl");
  return value === undefined ? null : Number(value);
}

export function numberingRef(properties: XmlNode | undefined): NumberingRef | null {
  const reference = child(properties, "w:numPr");
  if (!reference) return null;
  const level = childValue(reference, "w:ilvl");
  return {
    numId: childValue(reference, "w:numId") ?? null,
    level: level === undefined ? null : Number(level),
  };
}

/** 识别 “heading 1”“标题 1”“一级标题”“2级标题”。 */
function namedHeading(name: string): number | null {
  const numbered = /^(?:heading|标题)\s*([1-9])(?!\d)/iu.exec(name);
  if (numbered) return Number(numbered[1]);
  const ordinal = /^([一二三四五六七八九1-9])\s*级标题/u.exec(name);
  if (!ordinal) return null;
  const index = CHINESE_LEVELS.indexOf(ordinal[1]!);
  return index < 0 ? Number(ordinal[1]) : index + 1;
}

export class DocxStyles {
  readonly #styles = new Map<string, DocxStyle>();
  #defaultId: string | null = null;

  constructor(root: XmlNode | null) {
    for (const node of root?.children ?? []) {
      const id = node.attributes["w:styleId"];
      if (node.name !== "w:style" || !id) continue;
      const properties = child(node, "w:pPr");
      this.#styles.set(id, {
        id,
        name: childValue(node, "w:name") ?? id,
        basedOn: childValue(node, "w:basedOn") ?? null,
        outline: outlineLevel(properties),
        numbering: numberingRef(properties),
      });
      const isDefault = /^(?:1|true|on)$/u.test(node.attributes["w:default"] ?? "");
      if (isDefault && node.attributes["w:type"] === "paragraph") this.#defaultId = id;
    }
  }

  /** 编号样式引用的编号实例。 */
  numberingOf(styleId: string): string | null {
    return this.#styles.get(styleId)?.numbering?.numId ?? null;
  }

  /** 从自身样式沿 basedOn 向上找，离段落最近的设置优先。 */
  resolve(properties: XmlNode | undefined): ParagraphStyle {
    const chain = this.#chain(childValue(properties, "w:pStyle") ?? this.#defaultId);
    const direct = outlineLevel(properties);
    let heading = direct !== null && direct < 9 ? direct + 1 : null;
    let isTitle = false;
    if (direct === null) {
      for (const style of chain) {
        isTitle = /^(?:title|标题|文档标题)$/iu.test(style.name);
        heading = namedHeading(style.name);
        if (heading === null && style.outline !== null && style.outline < 9) {
          heading = style.outline + 1;
        }
        // 大纲级别 9（w:val）表示正文，不再看更上层的标题样式。
        if (isTitle || heading !== null || style.outline !== null) break;
      }
    }
    const own = numberingRef(properties);
    const inherited = chain.find((style) => style.numbering?.numId)?.numbering ?? null;
    return {
      heading,
      isTitle,
      isTableOfContents: chain.some((style) => /^(?:toc|目录)(?:[\s\d]|$)/iu.test(style.name)),
      isList: /^list/iu.test(chain[0]?.name ?? ""),
      numbering: own
        ? {
            numId: own.numId ?? inherited?.numId ?? null,
            level: own.level ?? inherited?.level ?? null,
          }
        : inherited,
      styleIds: chain.map((style) => style.id),
    };
  }

  #chain(start: string | null): DocxStyle[] {
    const chain: DocxStyle[] = [];
    let style = start ? this.#styles.get(start) : undefined;
    while (style && !chain.includes(style)) {
      chain.push(style);
      style = style.basedOn ? this.#styles.get(style.basedOn) : undefined;
    }
    return chain;
  }
}
