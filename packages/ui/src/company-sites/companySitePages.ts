import { useEffect, useRef } from "react";
import { create } from "zustand";
import type { CompanySitePage } from "./contract.js";

/** 每个标签页现在停在哪里。旁边的文档助手要看，标签页自己写；不经过外框，免得每次跳转都重画整个窗口。 */
const usePages = create<{ pages: Readonly<Record<string, CompanySitePage>> }>(() => ({
  pages: {},
}));

export function useCompanySitePage(tabId: string | null): CompanySitePage | null {
  return usePages((state) => (tabId === null ? null : (state.pages[tabId] ?? null)));
}

export function useReportCompanySitePage(
  tabId: string,
  { url, wantedUrl, signingIn, loadedAt }: Omit<CompanySitePage, "reload">,
  reload: () => void,
): void {
  const latestReload = useRef(reload);
  latestReload.current = reload;
  useEffect(() => {
    const reload = () => latestReload.current();
    const page: CompanySitePage = { url, wantedUrl, signingIn, loadedAt, reload };
    usePages.setState(({ pages }) => ({ pages: { ...pages, [tabId]: page } }));
  }, [loadedAt, signingIn, tabId, url, wantedUrl]);
  useEffect(
    () => () =>
      usePages.setState(({ pages }) => {
        const { [tabId]: _closed, ...rest } = pages;
        return { pages: rest };
      }),
    [tabId],
  );
}
