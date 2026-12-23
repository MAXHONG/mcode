import type { ParsedDocument } from "../contract.js";
import { lineAnchor } from "../anchors.js";
import { DocumentBuilder } from "../documentBuilder.js";
import { inferHeadingLevels } from "../headingRules.js";
import { cleanText } from "../textTools.js";

/** 不用空行分段的长文本按行切开，让出处能落到较小的范围。 */
const MAX_PARAGRAPH_CHARS = 2_000;

export function parseTextDocument(rawText: string): ParsedDocument {
  const lines = cleanText(rawText)
    .split("\n")
    .map((line) => line.trimEnd());
  const levels = inferHeadingLevels(lines);
  const builder = new DocumentBuilder();
  let start = 0;
  let paragraph: string[] = [];
  let size = 0;
  const flush = () => {
    if (paragraph.length > 0) {
      builder.text(lineAnchor(start, start + paragraph.length - 1), paragraph.join("\n"));
    }
    paragraph = [];
    size = 0;
  };
  lines.forEach((line, index) => {
    const level = levels[index];
    if (!line.trim() || level) flush();
    if (level) builder.heading(lineAnchor(index + 1), level, line);
    if (!line.trim() || level) return;
    if (size + line.length > MAX_PARAGRAPH_CHARS) flush();
    if (paragraph.length === 0) start = index + 1;
    paragraph.push(line);
    size += line.length;
  });
  flush();
  return builder.finish("text", null);
}
