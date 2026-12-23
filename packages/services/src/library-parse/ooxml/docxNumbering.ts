import type { DocxStyles, NumberingRef } from "./docxStyles.js";
import { formatNumber } from "./numerals.js";
import { child, childValue, type XmlNode } from "./xml.js";

interface NumberingLevel {
  start: number;
  format: string;
  /** 例如 “第%1条”，%N 是第 N 级的当前序号。 */
  text: string;
  separator: string;
  /** 把上级编号统一写成阿拉伯数字，用于“第一章”下的“1.1”。 */
  legal: boolean;
  /** 出现第几级后重新开始；缺省为任一上级，0 表示从不。 */
  restart: number | null;
  styleId: string | null;
}

interface NumberingInstance {
  abstractId: string;
  levels: Map<number, NumberingLevel>;
  startOverrides: Map<number, number>;
}

function readLevel(node: XmlNode): NumberingLevel {
  const suffix = childValue(node, "w:suff");
  const legal = child(node, "w:isLgl");
  const restart = childValue(node, "w:lvlRestart");
  return {
    start: Number(childValue(node, "w:start") ?? 0),
    format: childValue(node, "w:numFmt") ?? "decimal",
    text: childValue(node, "w:lvlText") ?? "",
    separator: suffix === "nothing" ? "" : " ",
    legal: legal !== undefined && !/^(?:0|false|off)$/u.test(legal.attributes["w:val"] ?? ""),
    restart: restart === undefined ? null : Number(restart),
    styleId: childValue(node, "w:pStyle") ?? null,
  };
}

function readLevels(node: XmlNode): Map<number, NumberingLevel> {
  const levels = new Map<number, NumberingLevel>();
  for (const level of node.children) {
    if (level.name === "w:lvl") levels.set(Number(level.attributes["w:ilvl"]), readLevel(level));
  }
  return levels;
}

function readInstances(root: XmlNode, styles: DocxStyles): Map<string, NumberingInstance> {
  const abstracts = new Map<string, XmlNode>();
  const abstractOf = new Map<string, string>();
  const nums = root.children.filter((node) => node.name === "w:num");
  for (const node of root.children) {
    if (node.name === "w:abstractNum") abstracts.set(node.attributes["w:abstractNumId"]!, node);
  }
  for (const node of nums) {
    abstractOf.set(node.attributes["w:numId"]!, childValue(node, "w:abstractNumId") ?? "");
  }
  /** numStyleLink 只写了样式名，真正的级别定义在该样式引用的编号里。 */
  const definition = (abstractId: string): string => {
    const node = abstracts.get(abstractId);
    const link = childValue(node, "w:numStyleLink");
    if (!node || !link || child(node, "w:lvl")) return abstractId;
    const numId = styles.numberingOf(link);
    return (numId && abstractOf.get(numId)) || abstractId;
  };
  const instances = new Map<string, NumberingInstance>();
  for (const node of nums) {
    const abstractId = definition(childValue(node, "w:abstractNumId") ?? "");
    const abstract = abstracts.get(abstractId);
    if (!abstract) continue;
    const levels = readLevels(abstract);
    const startOverrides = new Map<number, number>();
    for (const override of node.children) {
      if (override.name !== "w:lvlOverride") continue;
      const index = Number(override.attributes["w:ilvl"]);
      const replaced = child(override, "w:lvl");
      if (replaced) levels.set(index, readLevel(replaced));
      const start = childValue(override, "w:startOverride");
      if (start !== undefined) startOverrides.set(index, Number(start));
    }
    instances.set(node.attributes["w:numId"]!, { abstractId, levels, startOverrides });
  }
  return instances;
}

export interface NumberingLabel {
  /** 含分隔符；项目符号为空字符串。 */
  prefix: string;
  bullet: boolean;
}

/**
 * 还原 Word 自动编号。编号不在正文文字里，丢掉后“第三条”这样的出处就无法定位。
 * 必须按文档顺序对每个段落（包括表格里的）调用一次，计数才与 Word 一致。
 */
export class DocxNumbering {
  readonly #instances: Map<string, NumberingInstance>;
  /** 引用同一定义的多个编号实例共用计数。 */
  readonly #counters = new Map<string, Map<number, number>>();
  readonly #started = new Set<string>();

  constructor(root: XmlNode | null, styles: DocxStyles) {
    this.#instances = root ? readInstances(root, styles) : new Map();
  }

  next(reference: NumberingRef | null, styleIds: readonly string[]): NumberingLabel | null {
    const instance = reference?.numId ? this.#instances.get(reference.numId) : undefined;
    if (!reference?.numId || !instance) return null;
    const index = reference.level ?? this.#levelOfStyle(instance, styleIds) ?? 0;
    const level = instance.levels.get(index);
    if (!level) return null;
    const counters = this.#counters.get(instance.abstractId) ?? new Map<number, number>();
    this.#counters.set(instance.abstractId, counters);
    this.#advance(reference.numId, instance, index, counters);
    if (level.format === "bullet") return { prefix: "", bullet: true };
    if (level.format === "none" || !level.text) return { prefix: "", bullet: false };
    const text = level.text.replace(/%([1-9])/gu, (_, digit: string) => {
      const position = Number(digit) - 1;
      const definition = instance.levels.get(position);
      const value = counters.get(position) ?? definition?.start ?? 1;
      return formatNumber(value, level.legal ? "decimal" : (definition?.format ?? "decimal"));
    });
    // “一、”“（一）”后面不留空格，与手工输入的写法一致。
    const separator = /[、）]$/u.test(text) ? "" : level.separator;
    return { prefix: text + separator, bullet: false };
  }

  #levelOfStyle(instance: NumberingInstance, styleIds: readonly string[]): number | null {
    for (const styleId of styleIds) {
      for (const [index, level] of instance.levels) if (level.styleId === styleId) return index;
    }
    return null;
  }

  #advance(
    numId: string,
    instance: NumberingInstance,
    index: number,
    counters: Map<number, number>,
  ): void {
    const key = `${numId}:${index}`;
    const override = instance.startOverrides.get(index);
    const current = counters.get(index);
    if (override !== undefined && !this.#started.has(key)) counters.set(index, override);
    else
      counters.set(index, current === undefined ? instance.levels.get(index)!.start : current + 1);
    this.#started.add(key);
    for (const deeper of counters.keys()) {
      if (deeper <= index) continue;
      const restart = instance.levels.get(deeper)?.restart ?? null;
      if (restart === null || index < restart) counters.delete(deeper);
    }
  }
}
