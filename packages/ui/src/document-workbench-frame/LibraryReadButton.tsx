import { SparklesIcon } from "lucide-react";
import { isDocumentPlatformUrl } from "@mcode/shared";
import { TID_LIBRARY_DETAIL_READ } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useRememberOpenedDocument } from "@/document-workbench/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { LibraryReadButtonProps } from "./contract.js";
import { useOpenWorkbenchDocument } from "./openDocument.js";

/** 资料库文档详情里的“AI 阅读”，说法和公司网址工具栏上的一样。 */
export function LibraryReadButton({ document: { sourceUrl }, onOpened }: LibraryReadButtonProps) {
  const { intl } = useMcodeIntl();
  const openDocument = useOpenWorkbenchDocument();
  const rememberOpened = useRememberOpenedDocument();
  if (!sourceUrl || !isDocumentPlatformUrl(sourceUrl)) return null;
  return (
    <ControlHintTooltip title={intl.formatMessage({ id: "companySites.readHint" })}>
      <Button
        type="button"
        variant="outline"
        size="lg"
        data-testid={TID_LIBRARY_DETAIL_READ}
        onClick={() => {
          rememberOpened(sourceUrl);
          if (openDocument(sourceUrl)) onOpened();
        }}
      >
        <SparklesIcon data-icon="inline-start" aria-hidden="true" />
        {intl.formatMessage({ id: "companySites.read" })}
      </Button>
    </ControlHintTooltip>
  );
}
