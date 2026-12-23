import { useCallback, useMemo } from "react";
import { createUuid, MAX_SAVED_COMPANY_SITES, type CompanySite } from "@mcode/shared";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { logger } from "@/logger.js";
import type { CompanySiteDraft, SaveCompanySiteResult } from "./contract.js";

const EMPTY_SITES: readonly CompanySite[] = [];

/** 保存的公司网址。远端工作区打开时也读写这台电脑上的设置。 */
export function useSavedCompanySites() {
  const services = useBaseWorkspaceServices();
  const { settings, update } = useSettings({ services });
  const { settingService } = services;

  const change = useCallback(
    async (
      next: (sites: readonly CompanySite[]) => CompanySite[] | SaveCompanySiteResult,
    ): Promise<SaveCompanySiteResult> => {
      try {
        // 整份写回，先读最新的，免得盖掉另一个窗口刚加的。
        const result = next((await settingService.get()).companySites ?? EMPTY_SITES);
        if (typeof result === "string") return result;
        await update({ companySites: result });
        return "saved";
      } catch (error) {
        // 校验失败的错误里可能带着网址，只记类型。
        logger.warn("[company-sites] 保存公司网址失败", {
          error: error instanceof Error ? error.name : typeof error,
        });
        return "failed";
      }
    },
    [settingService, update],
  );

  const save = useCallback(
    (draft: CompanySiteDraft, id?: string) =>
      change((sites) => {
        if (sites.some((site) => site.id !== id && site.url === draft.url)) return "duplicate";
        if (id) return sites.map((site) => (site.id === id ? { id, ...draft } : site));
        if (sites.length >= MAX_SAVED_COMPANY_SITES) return "full";
        return [...sites, { id: createUuid(), ...draft }];
      }),
    [change],
  );
  const remove = useCallback(
    (id: string) => change((sites) => sites.filter((site) => site.id !== id)),
    [change],
  );

  const sites = settings?.companySites ?? EMPTY_SITES;
  return useMemo(() => ({ sites, save, remove }), [remove, save, sites]);
}
