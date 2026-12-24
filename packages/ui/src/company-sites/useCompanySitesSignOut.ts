import { useCallback } from "react";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

/** 退出所有公司网址的登录，并提示结果。打开着的页面会重新加载，调用前先让用户同意。 */
export function useCompanySitesSignOut(): () => Promise<boolean> {
  const { intl } = useMcodeIntl();
  const platform = usePlatform();
  return useCallback(async () => {
    const result = await platform.clearCompanySites?.().catch((error: unknown) => {
      logger.warn("[company-sites] 退出登录失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    const done = result?.success === true;
    toast(
      intl.formatMessage({ id: `companySites.signOut.${done ? "done" : "failed"}` }),
      done ? {} : { variant: "warning" },
    );
    return done;
  }, [intl, platform]);
}
