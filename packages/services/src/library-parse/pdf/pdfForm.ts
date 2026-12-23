import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { singleLine } from "../textTools.js";
import type { OpenedPdf } from "./pdfDocument.js";
import type { TextSpan } from "./pdfLines.js";

const MAX_FIELD_SIZE = 12;

interface Widget {
  subtype?: string;
  fieldType?: string;
  fieldValue?: unknown;
  checkBox?: boolean;
  radioButton?: boolean;
  buttonValue?: string;
  exportValue?: string;
  rect?: number[];
}

function fieldText(widget: Widget): string {
  const { fieldType, fieldValue } = widget;
  if (fieldType === "Btn") {
    if (!widget.checkBox && !widget.radioButton) return "";
    const on = widget.checkBox ? widget.exportValue : widget.buttonValue;
    return fieldValue && fieldValue !== "Off" && (!on || fieldValue === on) ? "☑" : "☐";
  }
  if (fieldType !== "Tx" && fieldType !== "Ch") return "";
  const values: unknown[] = Array.isArray(fieldValue) ? fieldValue : [fieldValue];
  return singleLine(values.filter((value) => typeof value === "string").join("、"));
}

/** 表单里填写的内容不在页面文字里，按输入框的位置放回所在的行。 */
export async function insertFormFields(
  pdf: OpenedPdf,
  page: PDFPageProxy,
  viewport: readonly number[],
  spans: TextSpan[],
): Promise<void> {
  const annotations = (await page.getAnnotations()) as Widget[];
  for (const widget of annotations) {
    const text = widget.subtype === "Widget" ? fieldText(widget) : "";
    const [left, bottom, right, top] = widget.rect ?? [];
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
}
