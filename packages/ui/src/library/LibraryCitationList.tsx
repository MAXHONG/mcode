import { useState } from "react";
import type { LibraryCitation } from "@mcode/shared";
import { TID_LIBRARY_CITATIONS } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip } from "@/panel-kit/index.js";
import { citationSourceLabel } from "./libraryAnswerText.js";
import { formatLibraryDay, libraryDocumentState } from "./libraryFormat.js";
import { useLibraryProductName } from "./useLibraryProductName.js";

const COLLAPSED_COUNT = 5;

/** 答案下方的出处：哪份文档、哪一节、原文摘录，以及是否核对过。 */
export function LibraryCitationList({
  citations,
  offlineConnectors,
  onOpen,
}: {
  citations: readonly LibraryCitation[];
  /** 回答时没有连上的产品：它们的出处不是核对不上，而是没有核对。 */
  offlineConnectors: readonly string[];
  onOpen: (citation: LibraryCitation) => void;
}) {
  const { intl, locale } = useMcodeIntl();
  const productName = useLibraryProductName();
  const [expanded, setExpanded] = useState(false);
  if (citations.length === 0) return null;
  const visible = expanded ? citations : citations.slice(0, COLLAPSED_COUNT);

  return (
    <section className="flex flex-col gap-2" data-testid={TID_LIBRARY_CITATIONS}>
      <h4 className="text-ui-sm font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "library.citation.title" })}
      </h4>
      <ol className="flex flex-col gap-1">
        {visible.map((citation) => {
          const source = libraryDocumentState({
            status: "ready",
            sourceState: citation.sourceState,
          });
          const { connector } = citation;
          const offline = connector !== undefined && offlineConnectors.includes(connector);
          return (
            <li key={citation.index}>
              <button
                type="button"
                className="flex w-full gap-2 rounded-lg px-2 py-1.5 text-left text-ui-sm transition-colors outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-input-border-focused"
                onClick={() => onOpen(citation)}
              >
                <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md bg-tag px-1 text-ui-xs tabular-nums text-foreground-subtle">
                  {citation.index}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="break-words text-foreground">
                      {citationSourceLabel(citation)}
                    </span>
                    <span className="shrink-0 text-foreground-subtle">
                      {connector ? `${productName(connector)} · ` : null}
                      {intl.formatMessage(
                        {
                          id: connector ? "library.detail.updatedAt" : "library.detail.contentAsOf",
                        },
                        { date: formatLibraryDay(citation.sourceModifiedAt, locale) },
                      )}
                    </span>
                    {citation.verified ? null : (
                      <PanelChip tone="warning">
                        {intl.formatMessage({
                          id: offline ? "library.citation.offline" : "library.citation.unverified",
                        })}
                      </PanelChip>
                    )}
                    {source ? (
                      <PanelChip tone={source.tone}>
                        {intl.formatMessage({ id: source.messageId })}
                      </PanelChip>
                    ) : null}
                  </span>
                  {citation.quote ? (
                    <span className="line-clamp-2 break-words text-foreground-subtle">
                      {citation.quote}
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {citations.length > COLLAPSED_COUNT ? (
        <Button
          type="button"
          variant="ghost"
          className="self-start text-foreground-subtle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {intl.formatMessage(
            { id: expanded ? "library.citation.showLess" : "library.citation.showAll" },
            { count: citations.length },
          )}
        </Button>
      ) : null}
    </section>
  );
}
