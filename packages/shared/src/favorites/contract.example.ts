/**
 * favorites-shared 标准调用示例：序列化收藏为标准 Frontmatter Markdown 并导出为纯文本。
 */
import type { FavoriteEntry } from "./contract.js";
import { formatSingleAnswerExport, serializeFavoriteMarkdown } from "./index.js";

export function exampleSerializeAndExportFavorite(entry: FavoriteEntry): {
  markdownFile: string;
  plainTextExport: string;
} {
  return {
    markdownFile: serializeFavoriteMarkdown(entry),
    plainTextExport: formatSingleAnswerExport({
      title: entry.title,
      content: entry.content,
      format: "txt",
      source: entry.source,
      tags: entry.tags,
      note: entry.note,
      createdAt: entry.createdAt,
    }).text,
  };
}
