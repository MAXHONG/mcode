import {
  ServiceChannels,
  type CreateFavoriteInput,
  type FavoriteEntry,
  type FavoritesStorageInfo,
  type ListFavoritesInput,
  type ListFavoritesResult,
  type UpdateFavoriteInput,
} from "@mcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * favorites-service 对外契约：本地开放 .md 收藏夹的唯一状态所有者。
 * 桌面端与 Linux Web 版共用同一套 RPC 接口与本地文件存储。
 */
export interface IFavoritesService {
  list(input?: ListFavoritesInput): Promise<ListFavoritesResult>;
  save(input: CreateFavoriteInput): Promise<FavoriteEntry>;
  update(input: UpdateFavoriteInput): Promise<FavoriteEntry>;
  remove(id: string): Promise<{ removed: boolean; trashedId?: string }>;
  restore(id: string): Promise<FavoriteEntry | null>;
  getStorageInfo(): Promise<FavoritesStorageInfo>;
  setStorageDir(dir: string | null): Promise<FavoritesStorageInfo>;
}

export const IFavoritesService = createServiceDescriptor<IFavoritesService>(
  ServiceChannels.Favorites,
);
