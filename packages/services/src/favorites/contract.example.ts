/**
 * favorites-service 标准调用示例：保存一条带标签的回答并按标签查询。
 */
import type { IFavoritesService } from "./contract.js";

export async function exampleSaveAndListFavorites(service: IFavoritesService) {
  const saved = await service.save({
    title: "Rust CUA 架构要点",
    content: "使用常驻守护进程与冻结原生句柄降低延迟。",
    tags: ["架构", "Rust"],
  });
  return {
    saved,
    matched: await service.list({ tags: ["Rust"] }),
  };
}
