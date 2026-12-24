import { useCallback, useMemo, useState } from "react";
import {
  DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
  type IAssistantDocumentsService,
  type IBroadcastService,
} from "@mcode/services";
import type { AssistantPage } from "@mcode/shared";
import {
  createServiceOverviewStore,
  useServiceOverviewState,
  type ServiceOverviewStore,
} from "@/panel-kit/index.js";
import type { UseAssistantPageChanged } from "./contract.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import {
  reportWorkbenchFailure,
  useWorkbenchErrorToast,
  workbenchFailureOf,
  type WorkbenchFailure,
} from "./workbenchErrors.js";

type PageStore = ServiceOverviewStore<AssistantPage, WorkbenchFailure>;

/** 会话、列表和“刷新页面”要问的是同一个网址，共用一次读取。只留最近用过的几个。 */
const MAX_PAGES = 20;
const storesByService = new WeakMap<IAssistantDocumentsService, Map<string, PageStore>>();

function pageStoreOf(
  service: IAssistantDocumentsService,
  broadcast: IBroadcastService,
  url: string,
): PageStore {
  const stores = storesByService.get(service) ?? new Map<string, PageStore>();
  storesByService.set(service, stores);
  const store =
    stores.get(url) ??
    createServiceOverviewStore<AssistantPage, WorkbenchFailure>({
      broadcast,
      channel: DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
      read: () => service.resolvePage({ url }),
      isUnavailable: (error) => workbenchFailureOf(error).kind === "unavailable",
      report: (error) => reportWorkbenchFailure("resolve-page", error),
    });
  stores.delete(url);
  stores.set(url, store);
  for (const oldest of stores.keys()) {
    if (stores.size <= MAX_PAGES) break;
    stores.delete(oldest);
  }
  return store;
}

export type ReadyPage = Extract<AssistantPage, { state: "ready" }>;

export interface PageDocument {
  /** 没有打开网页时为 none。failed 是没有问到，不是认不出来。 */
  status: "none" | "loading" | "failed" | "known";
  page: AssistantPage | null;
  ready: ReadyPage | null;
  refresh(): Promise<void>;
  /** 几个账号都能打开时，用户选了其中一个。 */
  chooseAccount(accountId: string): Promise<void>;
  choosing: boolean;
}

/** 网页停在的地址对应哪篇文档。 */
export function usePageDocument(url: string | null): PageDocument {
  const { documents, broadcast } = useWorkbenchServices();
  const store = useMemo(
    () => (documents && broadcast && url ? pageStoreOf(documents, broadcast, url) : null),
    [broadcast, documents, url],
  );
  const state = useServiceOverviewState(store);
  const [choosing, setChoosing] = useState(false);
  const showError = useWorkbenchErrorToast();
  const refresh = useCallback(async () => store?.refresh(), [store]);
  const chooseAccount = useCallback(
    async (accountId: string) => {
      if (!documents || !store || !url) return;
      setChoosing(true);
      try {
        store.accept(await documents.resolvePage({ url, accountId }));
      } catch (error) {
        showError("choose-account", error);
      } finally {
        setChoosing(false);
      }
    },
    [documents, showError, store, url],
  );
  const page = state.overview;
  return {
    status:
      !store || state.status === "unavailable"
        ? "none"
        : state.status === "ready"
          ? "known"
          : state.status,
    page,
    ready: page?.state === "ready" ? page : null,
    refresh,
    chooseAccount,
    choosing,
  };
}

export const useAssistantPageChanged: UseAssistantPageChanged = ({ url, loadedAt }) => {
  const { ready } = usePageDocument(url);
  return loadedAt !== null && (ready?.changedAt ?? 0) > loadedAt;
};
