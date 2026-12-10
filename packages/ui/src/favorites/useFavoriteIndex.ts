import { useEffect, useSyncExternalStore } from "react";
import type { FavoriteEntry, FavoriteTagStat } from "@mcode/shared";
import type { IFavoritesService } from "@mcode/services";
import { useOptionalServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import { errorMessageOf, isFavoritesChannelUnavailableError } from "./favoritesFormat.js";

/**
 * 收藏索引：`favoritesService` 持久化数据的 UI 只读投影，按 (sessionId, messageId) 建键。
 *
 * Bug 原因：消息底部收藏按钮的已收藏状态原本是组件局部 state，初始为 null，只有点击后才
 * list() 匹配；刷新页面、虚拟列表重新挂载、在收藏夹页删除条目后，已收藏的回复都显示为未收藏。
 * 修复：按服务实例共享一份模块级索引（每个服务只有一份），首次挂载加载一次并对并发请求去重；
 * 任何入口保存 / 编辑 / 删除 / 撤销成功后调用 invalidate() 重取，所有按钮通过订阅同步。
 * 匹配用 sessionId + messageId，不只按 messageId，避免不同会话的同名消息 ID 串号。
 */
export type FavoriteIndexStatus = "idle" | "loading" | "ready" | "error" | "unavailable";

export interface FavoriteIndexStore {
  subscribe(listener: () => void): () => void;
  getStatus(): FavoriteIndexStatus;
  getEntry(messageKey: string): FavoriteEntry | null;
  getAllTags(): readonly FavoriteTagStat[];
  /** 尚未加载过时发起首次加载；已加载、加载中或不可用时不做任何事。 */
  ensureLoaded(): void;
  /** 立即重取；进行中的刷新会在结束后再补一次，返回的 Promise 在最后一次结束后才完成，且永不 reject。 */
  refresh(): Promise<void>;
  /** 数据已变更：重取索引（一次成功的写操作也证明频道可用，会清除 unavailable）。 */
  invalidate(): void;
  /** 写操作遇到 Unknown channel 时调用：隐藏依赖收藏服务的入口。 */
  markUnavailable(): void;
}

interface FavoriteIndexState {
  status: FavoriteIndexStatus;
  byMessageKey: ReadonlyMap<string, FavoriteEntry>;
  allTags: readonly FavoriteTagStat[];
}

const EMPTY_STATE: FavoriteIndexState = { status: "idle", byMessageKey: new Map(), allTags: [] };

export function buildFavoriteMessageKey(
  sessionId: string | null | undefined,
  messageId: string,
): string {
  return `${sessionId?.trim() ?? ""}\u0000${messageId.trim()}`;
}

function createFavoriteIndexStore(service: IFavoritesService): FavoriteIndexStore {
  let state: FavoriteIndexState = EMPTY_STATE;
  const listeners = new Set<() => void>();
  let inflight: Promise<void> | null = null;
  let rerunRequested = false;

  const setState = (next: FavoriteIndexState) => {
    state = next;
    // 先拍快照再通知：listener 可能在回调里退订（组件卸载），直接遍历 Set 会跳过或重复。
    for (const listener of Array.from(listeners)) listener();
  };

  const loadOnce = async () => {
    try {
      const result = await service.list();
      const byMessageKey = new Map<string, FavoriteEntry>();
      for (const entry of result.items) {
        const messageId = entry.source?.messageId?.trim();
        if (!messageId) continue;
        const key = buildFavoriteMessageKey(entry.source?.sessionId, messageId);
        // list() 已按置顶、更新时间倒序；同一条消息保留第一条（最新）。
        if (!byMessageKey.has(key)) byMessageKey.set(key, entry);
      }
      setState({ status: "ready", byMessageKey, allTags: result.allTags });
    } catch (error) {
      if (isFavoritesChannelUnavailableError(error)) {
        rerunRequested = false;
        setState({ ...EMPTY_STATE, status: "unavailable" });
        return;
      }
      logger.warn("[favorites-index] 刷新收藏索引失败", { error: errorMessageOf(error) });
      // 保留上一次成功的投影，只有从未成功时才进入 error。
      if (state.status !== "ready") setState({ ...state, status: "error" });
    }
  };

  const runRefresh = (): Promise<void> => {
    if (inflight) {
      rerunRequested = true;
      return inflight;
    }
    if (state.status === "idle") setState({ ...state, status: "loading" });
    inflight = (async () => {
      try {
        do {
          rerunRequested = false;
          await loadOnce();
        } while (rerunRequested);
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getStatus: () => state.status,
    getEntry: (messageKey) => state.byMessageKey.get(messageKey) ?? null,
    getAllTags: () => state.allTags,
    ensureLoaded() {
      if (state.status === "idle") void runRefresh();
    },
    refresh() {
      if (state.status === "unavailable") return Promise.resolve();
      return runRefresh();
    },
    invalidate() {
      if (state.status === "unavailable") setState({ ...state, status: "idle" });
      void runRefresh();
    },
    markUnavailable() {
      rerunRequested = false;
      setState({ ...EMPTY_STATE, status: "unavailable" });
    },
  };
}

// 按服务实例隔离：远程 workspace 或测试注入的服务各自一份索引，服务被回收时索引随之回收。
const storesByService = new WeakMap<IFavoritesService, FavoriteIndexStore>();

function getFavoriteIndexStore(service: IFavoritesService): FavoriteIndexStore {
  let store = storesByService.get(service);
  if (!store) {
    store = createFavoriteIndexStore(service);
    storesByService.set(service, store);
  }
  return store;
}

/** 收藏服务的唯一 UI 访问入口（组件通过 hook 取服务，不直接调用 useServices）。 */
export function useFavoritesService(): IFavoritesService | null {
  return useOptionalServices()?.favoritesService ?? null;
}

export function useFavoriteIndexStore(): FavoriteIndexStore | null {
  const service = useFavoritesService();
  return service ? getFavoriteIndexStore(service) : null;
}

const noopSubscribe = () => () => {};

/**
 * 订阅单条消息的收藏投影。selector 只返回该键的条目引用与状态字符串，
 * 未收藏的行在索引刷新时快照不变，不会因为其它消息被收藏而重渲染。
 */
export function useFavoriteMessageEntry(
  store: FavoriteIndexStore | null,
  messageKey: string | null,
  enabled: boolean,
): { entry: FavoriteEntry | null; status: FavoriteIndexStatus } {
  const subscribe = store && enabled ? store.subscribe : noopSubscribe;
  const entry = useSyncExternalStore(
    subscribe,
    () => (store && enabled && messageKey ? store.getEntry(messageKey) : null),
    () => null,
  );
  const status = useSyncExternalStore(
    subscribe,
    (): FavoriteIndexStatus => (store && enabled ? store.getStatus() : "unavailable"),
    (): FavoriteIndexStatus => "idle",
  );
  useEffect(() => {
    if (enabled && store) store.ensureLoaded();
  }, [enabled, store]);
  return { entry, status };
}
