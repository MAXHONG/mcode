import type { LibraryDocument } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip } from "@/panel-kit/index.js";
import { highlightLibraryText, libraryDocumentState } from "./libraryFormat.js";

export function LibraryStatusChip({
  document,
}: {
  document: Pick<LibraryDocument, "status" | "sourceState" | "issue">;
}) {
  const { intl } = useMcodeIntl();
  const state = libraryDocumentState(document);
  if (!state) return null;
  return <PanelChip tone={state.tone}>{intl.formatMessage({ id: state.messageId })}</PanelChip>;
}

export function LibraryHighlight({ text, terms }: { text: string; terms: readonly string[] }) {
  if (terms.length === 0) return text;
  return highlightLibraryText(text, terms).map((part, index) =>
    part.hit ? (
      <mark key={index} className="rounded-sm bg-find-highlight font-medium text-foreground">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}
