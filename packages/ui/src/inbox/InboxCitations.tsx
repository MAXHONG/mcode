import { useState } from "react";
import { FileTextIcon } from "lucide-react";
import type { LibraryCitation } from "@mcode/shared";
import { TID_INBOX_CITATION } from "@mcode/shared/test-ids";
import { useCompanySiteLinks } from "@/company-sites/links.js";
import { useInboxPage } from "./inboxContext.js";
import { useOpenLink } from "./InboxPlainText.js";
import { useInboxText } from "./inboxText.js";
import { isHttpsUrl } from "./plainText.js";

/** 先列这么多，其余点开再看，免得把上面的对话挤没。 */
const SHOWN = 3;
const ENTRY =
  "flex max-w-full items-start gap-1.5 rounded-md text-left text-ui-sm leading-6 outline-none";
const LINK = "hover:underline focus-visible:ring-2 focus-visible:ring-input-border-focused";

/** 草稿依据的公司资料。原文在公司网址上就直接并排打开，其他的到资料库里看；手机没有资料库，都打开原文。 */
export function InboxCitations({ citations }: { citations: readonly LibraryCitation[] }) {
  const text = useInboxText();
  const { onOpenLibraryDocument } = useInboxPage();
  const openLink = useOpenLink();
  const companySites = useCompanySiteLinks();
  const [expanded, setExpanded] = useState(false);
  if (citations.length === 0) return null;
  const openerOf = ({ documentId, sourceUrl }: LibraryCitation): (() => void) | null => {
    if (sourceUrl && (companySites?.isCompanySite(sourceUrl) || !onOpenLibraryDocument))
      return isHttpsUrl(sourceUrl) ? () => openLink(sourceUrl) : null;
    return onOpenLibraryDocument ? () => onOpenLibraryDocument(documentId) : null;
  };
  const shown = expanded ? citations : citations.slice(0, SHOWN);
  return (
    <div className="flex flex-col">
      <span className="text-ui-sm leading-6 text-foreground-subtle">{text("draft.citations")}</span>
      <ul className="flex flex-wrap gap-x-4">
        {shown.map((citation) => {
          const details = [
            citation.section,
            citation.verified ? null : text("draft.citationUnverified"),
          ].filter(Boolean);
          const open = openerOf(citation);
          const label = (
            <>
              <FileTextIcon
                className="mt-[0.3rem] size-3.5 shrink-0 text-foreground-subtle"
                aria-hidden="true"
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {citation.title}
                {details.length > 0 ? (
                  <span className="text-foreground-subtle"> · {details.join(" · ")}</span>
                ) : null}
              </span>
            </>
          );
          return (
            <li key={citation.index} className="max-w-full" data-testid={TID_INBOX_CITATION}>
              {open ? (
                <button type="button" className={`${ENTRY} ${LINK}`} onClick={open}>
                  {label}
                </button>
              ) : (
                <span className={ENTRY}>{label}</span>
              )}
            </li>
          );
        })}
        {shown.length < citations.length ? (
          <li>
            <button
              type="button"
              className={`${ENTRY} ${LINK} text-foreground-subtle underline underline-offset-2`}
              onClick={() => setExpanded(true)}
            >
              {text("draft.moreCitations", { count: citations.length - SHOWN })}
            </button>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
