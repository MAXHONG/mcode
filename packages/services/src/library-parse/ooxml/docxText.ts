import type { DocxNumbering, NumberingLabel } from "./docxNumbering.js";
import type { DocxStyles, ParagraphStyle } from "./docxStyles.js";
import { symbolText } from "./docxSymbols.js";
import { child, childValue, isOn, localName, type XmlFilter, type XmlNode } from "./xml.js";
import type { CellMerge } from "../tableShape.js";

/** 读树时就丢弃的标签：格式、域代码，以及 mc:Fallback（与 mc:Choice 内容重复）。 */
export const DOCX_FILTER: XmlFilter = {
  skipped: new Set([
    "w:sectPr",
    "w:instrText",
    "w:delText",
    "w:tblPr",
    "w:tblGrid",
    "w:sdtPr",
    "w:rt",
    "mc:Fallback",
  ]),
  // 文字格式里只有删除线影响内容；段落标记上的 del、moveFrom 说明整段已被修订删除。
  only: { "w:rPr": new Set(["w:strike", "w:dstrike", "w:del", "w:moveFrom"]) },
};
/** 修订里已删除或移走的内容。 */
const REMOVED_TAGS: ReadonlySet<string> = new Set(["w:del", "w:moveFrom"]);
/** 只起包裹作用、内容照常显示的标签。 */
const WRAPPERS: ReadonlySet<string> = new Set([
  "w:sdt",
  "w:sdtContent",
  "w:customXml",
  "w:smartTag",
  "w:ins",
  "w:moveTo",
]);
export interface DocxParagraph {
  text: string;
  style: ParagraphStyle;
  label: NumberingLabel | null;
  /** 这一段引用的脚注、尾注，含“[注1]”标记。 */
  notes: string[];
}

export interface DocxTable {
  cells: string[][];
  merges: CellMerge[];
  /** 单元格引用的脚注、尾注，含“[注1]”标记；单元格文字里也有同样的标记。 */
  notes: Array<{ row: number; column: number; text: string }>;
}

/** 比这更小的多半是徽标、图标或签名，不提示有内容没读到。单位 EMU，约 8 × 5 厘米。 */
const MIN_IMAGE_WIDTH = 2_880_000;
const MIN_IMAGE_HEIGHT = 1_800_000;
const EMU_PER_UNIT: Record<string, number> = {
  pt: 12_700,
  in: 914_400,
  cm: 360_000,
  mm: 36_000,
  px: 9_525,
};

function findLocal(node: XmlNode, name: string): XmlNode | undefined {
  for (const item of node.children) {
    if (localName(item.name) === name) return item;
    const found = findLocal(item, name);
    if (found) return found;
  }
  return undefined;
}

/** 由 .doc 转来的图片没有 extent，尺寸写在 v:shape 的 style 里。取不到时返回 null。 */
function shapeSize(node: XmlNode): { width: number; height: number } | null {
  const style = findLocal(node, "shape")?.attributes.style ?? "";
  const [width, height] = ["width", "height"].map((name) => {
    const match = new RegExp(`(?:^|;)\\s*${name}:\\s*([\\d.]+)(pt|in|cm|mm|px)`, "iu").exec(style);
    return match && Number(match[1]) * EMU_PER_UNIT[match[2]!.toLowerCase()]!;
  });
  return width && height ? { width, height } : null;
}

/** 段落标记被修订删除或移走，且没有剩下文字时，整段在接受修订后不存在。 */
function isRemovedMark(properties: XmlNode | undefined): boolean {
  const mark = child(properties, "w:rPr");
  return mark?.children.some((item) => REMOVED_TAGS.has(item.name)) ?? false;
}

/** 展开包裹标签后，返回指定名称的直接内容。 */
export function* contentOf(node: XmlNode): Generator<XmlNode> {
  for (const item of node.children) {
    if (WRAPPERS.has(item.name)) yield* contentOf(item);
    else if (!REMOVED_TAGS.has(item.name)) yield item;
  }
}

/** 脚注、尾注的正文，按 `footnote:3` 这样的键查找。 */
export type DocxNotes = ReadonlyMap<string, XmlNode>;

export class DocxTextReader {
  /** 正文里较大的图片数。 */
  images = 0;
  /** 图表、SmartArt 和嵌入文档：文字存在别的部件里，没有读取。 */
  unread = 0;
  #noteCount = 0;
  #notes: string[] = [];

  constructor(
    private readonly styles: DocxStyles,
    private readonly numbering: DocxNumbering,
    private readonly notes: DocxNotes,
  ) {}

  paragraph(node: XmlNode): DocxParagraph {
    const properties = child(node, "w:pPr");
    const style = this.styles.resolve(properties);
    const outer = this.#notes;
    this.#notes = [];
    // 编号要在读内容之前取：文本框里的段落排在它后面。
    const removed = isRemovedMark(properties) && !this.#hasText(node);
    const label = removed ? null : this.numbering.next(style.numbering, style.styleIds);
    const text = this.#runs(node).trim();
    const notes = this.#notes;
    this.#notes = outer;
    return { text: text && label ? label.prefix + text : text, style, label, notes };
  }

  table(node: XmlNode): DocxTable {
    const cells: string[][] = [];
    const merges: CellMerge[] = [];
    const notes: DocxTable["notes"] = [];
    /** 每一列当前向下延伸的合并区域。 */
    const open = new Map<number, CellMerge>();
    for (const row of contentOf(node)) {
      if (row.name !== "w:tr" || child(child(row, "w:trPr"), "w:del")) continue;
      const top = cells.length;
      const values: string[] = [];
      let left = Number(childValue(child(row, "w:trPr"), "w:gridBefore") ?? 0);
      for (const cell of contentOf(row)) {
        if (cell.name !== "w:tc") continue;
        const properties = child(cell, "w:tcPr");
        const span = Math.max(1, Number(childValue(properties, "w:gridSpan") ?? 1));
        const vertical = child(properties, "w:vMerge");
        const right = left + span - 1;
        const above = open.get(left);
        const content = this.#cell(cell);
        if (vertical && vertical.attributes["w:val"] !== "restart" && above) above.bottom = top;
        else {
          values[left] = content.text;
          for (const text of content.notes) notes.push({ row: top, column: left, text });
          const merge = { top, bottom: top, left, right };
          if (span > 1 || vertical) merges.push(merge);
          if (vertical) open.set(left, merge);
          else open.delete(left);
        }
        left = right + 1;
      }
      cells.push(Array.from(values, (value) => value ?? ""));
    }
    const width = Math.max(0, ...merges.map((merge) => merge.right + 1));
    for (const row of cells) while (row.length < width) row.push("");
    return { cells, merges, notes };
  }

  #cell(cell: XmlNode): { text: string; notes: string[] } {
    const lines: string[] = [];
    const notes: string[] = [];
    for (const item of contentOf(cell)) {
      if (item.name === "w:p") {
        const paragraph = this.paragraph(item);
        // “序号”列常常只有自动编号，没有文字。
        lines.push(paragraph.text || (paragraph.label?.prefix.trim() ?? ""));
        notes.push(...paragraph.notes);
      } else if (item.name === "w:tbl") lines.push(...this.#nestedTable(item, notes));
    }
    return { text: lines.filter(Boolean).join("\n"), notes };
  }

  /** 单元格或文本框里的表格，一行写成一行文字；脚注交给外层。 */
  #nestedTable(node: XmlNode, notes: string[]): string[] {
    const table = this.table(node);
    notes.push(...table.notes.map((note) => note.text));
    return table.cells.map((row) => row.filter(Boolean).join(" "));
  }

  /** 修订后还有没有内容；只用来判断整段是否已删除。 */
  #hasText(node: XmlNode): boolean {
    return node.children.some((item) => {
      if (REMOVED_TAGS.has(item.name) || item.name === "w:pPr") return false;
      return item.name === "w:t" ? item.text.trim() !== "" : this.#hasText(item);
    });
  }

  #note(node: XmlNode, kind: "footnote" | "endnote"): string {
    const note = this.notes.get(`${kind}:${node.attributes["w:id"]}`);
    if (!note) return "";
    this.#noteCount += 1;
    const marker = `[注${this.#noteCount}]`;
    const lines: string[] = [];
    for (const item of contentOf(note)) {
      if (item.name === "w:p") lines.push(this.paragraph(item).text);
      else if (item.name === "w:tbl")
        lines.push(...this.table(item).cells.map((row) => row.join(" ")));
    }
    this.#notes.push(`${marker} ${lines.filter(Boolean).join("\n")}`);
    return marker;
  }

  #countDrawing(node: XmlNode): void {
    if (findLocal(node, "relIds") || findLocal(node, "chart")) {
      this.unread += 1;
      return;
    }
    if (!findLocal(node, "blip") && !findLocal(node, "imagedata")) return;
    const extent = findLocal(node, "extent")?.attributes;
    const size = extent ? { width: Number(extent.cx), height: Number(extent.cy) } : shapeSize(node);
    const isSmall = size && (size.width < MIN_IMAGE_WIDTH || size.height < MIN_IMAGE_HEIGHT);
    if (!isSmall) this.images += 1;
  }

  /** 段落里的可见文字。文本框等嵌套段落另起一行。 */
  #runs(node: XmlNode): string {
    let text = "";
    for (const item of node.children) {
      switch (item.name) {
        case "w:t":
        case "m:t":
          text += item.text;
          break;
        case "w:tab":
        case "w:ptab":
          text += "\t";
          break;
        case "w:br":
        case "w:cr":
          text += "\n";
          break;
        case "w:noBreakHyphen":
          text += "-";
          break;
        case "w:sym":
          text += symbolText(item);
          break;
        case "w:pPr":
          break;
        case "w:r": {
          const properties = child(item, "w:rPr");
          const inner = this.#runs(item);
          // 用删除线作废旧标准很常见，不标出来就会多出一个看似有效的数字。
          const struck =
            isOn(child(properties, "w:strike")) || isOn(child(properties, "w:dstrike"));
          text += struck && inner.trim() ? `~~${inner}~~` : inner;
          break;
        }
        case "w:footnoteReference":
          text += this.#note(item, "footnote");
          break;
        case "w:endnoteReference":
          text += this.#note(item, "endnote");
          break;
        case "w:object":
          if (findLocal(item, "OLEObject")) this.unread += 1;
          text += this.#runs(item);
          break;
        case "w:drawing":
        case "w:pict":
          this.#countDrawing(item);
          text += this.#runs(item);
          break;
        case "w:p": {
          const nested = this.paragraph(item);
          text += `\n${nested.text}\n`;
          this.#notes.push(...nested.notes);
          break;
        }
        case "w:tbl":
          for (const row of this.#nestedTable(item, this.#notes)) text += `\n${row}\n`;
          break;
        default:
          if (!REMOVED_TAGS.has(item.name)) text += this.#runs(item);
      }
    }
    // 同一段删除线文字常被拆成好几个片段。
    return text.replaceAll("~~~~", "");
  }
}
