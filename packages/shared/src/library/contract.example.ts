/**
 * library-shared 标准调用示例：按扩展名判断格式，并把用户填写的日期换成可比较的区间。
 */
import type { LibraryDocument } from "./contract.js";
import { libraryDateOverlaps, libraryFormatOf, parseLibraryDate } from "./index.js";

export function exampleDocumentsOfNovember(documents: readonly LibraryDocument[]) {
  const november = parseLibraryDate("2026年11月");
  if (!november) return [];
  return documents.filter(
    (document) =>
      libraryFormatOf(document.fileName) !== null &&
      document.date !== null &&
      libraryDateOverlaps(document.date, november),
  );
}
