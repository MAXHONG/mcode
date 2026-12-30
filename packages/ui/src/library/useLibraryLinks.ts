import { useCallback } from "react";
import type { LibraryDocument } from "@mcode/shared";
import { useCompanySiteLinks } from "@/company-sites/links.js";
import { toast } from "@/components/ui/toast.js";
import { spaceLatin } from "@/connectors/index.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { isLibrarySourceUrl } from "./libraryFormat.js";
import { useLibraryProductName } from "./useLibraryProductName.js";

/** 打开原文件和来源链接。原文件只有桌面能打开：网页看到的路径在运行 mcode 的电脑上。 */
export function useLibraryLinks() {
  const { intl } = useMcodeIntl();
  const productName = useLibraryProductName();
  const platform = useOptionalPlatform();
  const companySites = useCompanySiteLinks();

  /** 在线文档写明会打开哪个产品。 */
  const urlLabel = ({ remote }: Pick<LibraryDocument, "remote">) =>
    remote
      ? spaceLatin(
          intl.formatMessage(
            { id: "library.original.openIn" },
            { product: productName(remote.connector) },
          ),
        )
      : intl.formatMessage({ id: "library.original.openUrl" });
  const openUrl = useCallback(
    (url: string) => {
      if (!isLibrarySourceUrl(url) || companySites?.openLink(url)) return;
      platform?.openExternal(url);
    },
    [companySites, platform],
  );
  const openFile = useCallback(
    async (path: string) => {
      const result = await platform?.openExternalFile?.(path).catch(() => ({ success: false }));
      if (!result?.success)
        toast(intl.formatMessage({ id: "library.original.openFailed" }), { variant: "warning" });
    },
    [intl, platform],
  );
  const canOpenFile = useCallback(
    (document: Pick<LibraryDocument, "sourcePath" | "sourceState">) =>
      Boolean(platform?.canOpenLocalFiles && platform.openExternalFile && document.sourcePath) &&
      document.sourceState !== "missing",
    [platform],
  );
  return { urlLabel, openUrl, openFile, canOpenFile };
}
