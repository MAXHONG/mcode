/**
 * library-service 标准调用示例：指定模型、导入文件，再按关键词查文档。
 */
import type { LibraryModelRef } from "@mcode/shared";
import type { ILibraryService } from "./contract.js";

export async function exampleImportAndSearch(
  service: ILibraryService,
  model: LibraryModelRef,
  paths: string[],
) {
  await service.updateSettings({ readerModel: model, answerModel: null });
  const imported = await service.importFiles(paths);
  const rejected = imported.items.filter((item) => item.outcome === "rejected");
  const found = await service.listDocuments({ query: "异常事件", limit: 20 });
  return { rejected, titles: found.items.map((item) => item.title) };
}
