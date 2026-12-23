import type { DocxNumbering, NumberingLabel } from "./docxNumbering.js";
import type { DocxStyles, ParagraphStyle } from "./docxStyles.js";
import { child, childValue, type XmlNode } from "./xml.js";
import type { CellMerge } from "../tableShape.js";

/** 读树时就丢弃的标签：格式、域代码，以及 mc:Fallback（与 mc:Choice 内容重复）。 */
export const SKIPPED_TAGS: ReadonlySet<string> = new Set([
  "w:rPr",
  "w:sectPr",
  "w:instrText",
  "w:delText",
  "w:tblPr",
  "w:tblGrid",
  "w:sdtPr",
  "w:rt",
  "mc:Fallback",
]);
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
/** 审批表常用 Wingdings 符号当复选框，字符本身在私有区，不换掉就看不出是否勾选。 */
const SYMBOLS: Readonly<Record<string, string>> = {
  "Wingdings:FE": "☑",
  "Wingdings:FD": "☒",
  "Wingdings:FC": "✓",
  "Wingdings:FB": "✗",
  "Wingdings:A8": "☐",
  "Wingdings:6F": "☐",
  "Wingdings 2:52": "☑",
  "Wingdings 2:54": "☒",
  "Wingdings 2:50": "✓",
  "Wingdings 2:A3": "☐",
};

export interface DocxParagraph {
  text: string;
  style: ParagraphStyle;
  label: NumberingLabel | null;
}

export interface DocxTable {
  cells: string[][];
  merges: CellMerge[];
}

function symbolText(node: XmlNode): string {
  const font = node.attributes["w:font"] ?? "";
  const code = Number.parseInt(node.attributes["w:char"] ?? "", 16) & 0xff;
  return SYMBOLS[`${font}:${code.toString(16).toUpperCase()}`] ?? "";
}

/** 展开包裹标签后，返回指定名称的直接内容。 */
export function* contentOf(node: XmlNode): Generator<XmlNode> {
  for (const item of node.children) {
    if (WRAPPERS.has(item.name)) yield* contentOf(item);
    else if (!REMOVED_TAGS.has(item.name)) yield item;
  }
}

export class DocxTextReader {
  constructor(
    private readonly styles: DocxStyles,
    private readonly numbering: DocxNumbering,
  ) {}

  paragraph(node: XmlNode): DocxParagraph {
    const style = this.styles.resolve(child(node, "w:pPr"));
    const label = this.numbering.next(style.numbering, style.styleIds);
    const text = this.#runs(node).trim();
    return { text: text && label ? label.prefix + text : text, style, label };
  }

  table(node: XmlNode): DocxTable {
    const cells: string[][] = [];
    const merges: CellMerge[] = [];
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
        const text = this.#cell(cell);
        if (vertical && vertical.attributes["w:val"] !== "restart" && above) above.bottom = top;
        else {
          values[left] = text;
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
    return { cells, merges };
  }

  #cell(cell: XmlNode): string {
    const lines: string[] = [];
    for (const item of contentOf(cell)) {
      if (item.name === "w:p") lines.push(this.paragraph(item).text);
      else if (item.name === "w:tbl") {
        for (const row of this.table(item).cells) lines.push(row.filter(Boolean).join(" "));
      }
    }
    return lines.filter(Boolean).join("\n");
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
        case "w:p":
          text += `\n${this.paragraph(item).text}\n`;
          break;
        case "w:tbl":
          for (const row of this.table(item).cells) text += `\n${row.filter(Boolean).join(" ")}\n`;
          break;
        default:
          if (!REMOVED_TAGS.has(item.name)) text += this.#runs(item);
      }
    }
    return text;
  }
}
