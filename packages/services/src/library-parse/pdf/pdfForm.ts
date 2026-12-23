import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { singleLine } from "../textTools.js";
import type { OpenedPdf } from "./pdfDocument.js";
import type { TextSpan } from "./pdfLines.js";

const MAX_FIELD_SIZE = 12;

/** 不属于正文的批注：便笺、高亮说明等。其余带文字的只有“添加文字”（FreeText）写在页面上。 */
const COMMENTS: ReadonlySet<string> = new Set([
  "Text",
  "Highlight",
  "Underline",
  "Squiggly",
  "StrikeOut",
  "Caret",
  "Square",
  "Circle",
  "Line",
  "Polygon",
  "PolyLine",
  "Ink",
  "Stamp",
]);
const HIDDEN_FLAG = 2;

interface PdfAnnotation {
  subtype?: string;
  fieldType?: string;
  fieldValue?: unknown;
  checkBox?: boolean;
  radioButton?: boolean;
  buttonValue?: string;
  exportValue?: string;
  options?: Array<{ exportValue: string; displayValue: string }>;
  contentsObj?: { str: string };
  annotationFlags?: number;
  rect?: number[];
}

function fieldText(widget: PdfAnnotation): string {
  const { fieldType, fieldValue } = widget;
  if (fieldType === "Btn") {
    if (!widget.checkBox && !widget.radioButton) return "";
    const on = widget.checkBox ? widget.exportValue : widget.buttonValue;
    return fieldValue && fieldValue !== "Off" && (!on || fieldValue === on) ? "☑" : "☐";
  }
  if (fieldType !== "Tx" && fieldType !== "Ch") return "";
  const values: unknown[] = Array.isArray(fieldValue) ? fieldValue : [fieldValue];
  // 下拉框存的可能是内部代码，页面上看到的是 displayValue。
  const shown = values.map(
    (value) =>
      widget.options?.find((option) => option.exportValue === value)?.displayValue ?? value,
  );
  return singleLine(shown.filter((value) => typeof value === "string").join("、"));
}

function writtenText(annotation: PdfAnnotation): string {
  if (annotation.subtype === "Widget") return fieldText(annotation);
  if (annotation.subtype !== "FreeText") return "";
  if ((annotation.annotationFlags ?? 0) & HIDDEN_FLAG) return "";
  return singleLine(annotation.contentsObj?.str ?? "");
}

/**
 * 表单里填写的和用“添加文字”写上去的内容不在页面文字里，按位置放回所在的行。
 * 返回没有读取的批注数。
 */
export async function insertAnnotations(
  pdf: OpenedPdf,
  page: PDFPageProxy,
  viewport: readonly number[],
  spans: TextSpan[],
): Promise<number> {
  const annotations = (await page.getAnnotations()) as PdfAnnotation[];
  for (const annotation of annotations) {
    const text = writtenText(annotation);
    const [left, bottom, right, top] = annotation.rect ?? [];
    if (!text || left === undefined || bottom === undefined) continue;
    if (right === undefined || top === undefined) continue;
    const size = Math.min(MAX_FIELD_SIZE, Math.abs(top - bottom) * 0.8);
    // 多行输入框从顶部写起，单行的基线靠近底部。
    const baseline = Math.max(bottom + size * 0.25, top - size * 1.2);
    const [, , , , x = 0, y = 0] = pdf.transform(viewport, [1, 0, 0, 1, left, baseline]);
    const field = { text, x, y, width: Math.abs(right - left), size, endsLine: false };
    const sameLine = spans.filter(
      (span) => span.text.trim() && Math.abs(span.y - y) <= Math.max(span.size, size) * 0.5,
    );
    const before = sameLine.findLast((span) => span.x <= x) ?? sameLine[0];
    if (before) {
      const index = spans.indexOf(before);
      spans.splice(index + 1, 0, { ...field, y: before.y, endsLine: before.endsLine });
      before.endsLine = false;
      continue;
    }
    const next = spans.findIndex((span) => span.y > y);
    spans.splice(next < 0 ? spans.length : next, 0, { ...field, endsLine: true });
  }
  return annotations.filter(
    ({ subtype = "", contentsObj }) => COMMENTS.has(subtype) && contentsObj?.str.trim(),
  ).length;
}
