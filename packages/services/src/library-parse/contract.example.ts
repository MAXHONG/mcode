/**
 * library-parse 标准调用示例：解析一份 Word 文档并取出某一章的正文。
 */
import type { LibraryParser } from "./contract.js";

export async function exampleReadChapter(parser: LibraryParser, filePath: string, chapter: string) {
  const document = await parser.parse({ filePath, format: "docx" });
  return document.blocks
    .filter((block) => block.headingPath.some((heading) => heading.includes(chapter)))
    .map((block) => ({ anchor: block.anchor, text: block.text }));
}
