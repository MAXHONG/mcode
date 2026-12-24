import { createContext, useContext, useMemo, type ComponentProps, type ReactNode } from "react";
import { cjk } from "@streamdown/cjk";
import { Streamdown } from "streamdown";
import { parseLibraryCitationHref, type LibraryCitation } from "@mcode/shared";
import { TID_LIBRARY_CITATION } from "@mcode/shared/test-ids";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { MarkdownBlockquote } from "@/components/ai-elements/markdown-blockquote.js";
import {
  MarkdownListItem,
  MarkdownOrderedList,
  MarkdownUnorderedList,
} from "@/components/ai-elements/markdown-list.js";
import {
  MarkdownTable,
  MarkdownTableBody,
  MarkdownTableCell,
  MarkdownTableHead,
  MarkdownTableHeader,
  MarkdownTableRow,
} from "@/components/ai-elements/markdown-table.js";
import { STREAMDOWN_CONTROLS } from "@/components/ai-elements/streamdown-controls.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { citationSourceLabel } from "./libraryAnswerText.js";
import { useLibraryLinks } from "./useLibraryLinks.js";

type NodeProps<Tag extends keyof React.JSX.IntrinsicElements> = ComponentProps<Tag> & {
  node?: unknown;
};

interface CitationHandlers {
  citations: readonly LibraryCitation[];
  onOpen: (citation: LibraryCitation) => void;
  /** 网址只当文字显示，不能点。 */
  isPlain: boolean;
}

const PLAIN: CitationHandlers = { citations: [], onOpen: () => {}, isPlain: true };

/** Streamdown 的比较函数不看 components，出处和回调经 context 传给链接组件。 */
const CitationContext = createContext<CitationHandlers>(PLAIN);

/**
 * 答案正文。没有直接用 MessageResponse：它不认识出处锚点，并且会加载正文里的远程图片；
 * 答案由模型根据外部文档写成，图片地址可能把资料内容带出去。解析、消毒和表格、列表沿用同一套组件。
 */
export function LibraryAnswerMarkdown({
  text,
  citations,
  onOpenCitation,
}: {
  text: string;
  citations: readonly LibraryCitation[];
  onOpenCitation: (citation: LibraryCitation) => void;
}) {
  const handlers = useMemo(
    () => ({ citations, onOpen: onOpenCitation, isPlain: false }),
    [citations, onOpenCitation],
  );
  return (
    <CitationContext.Provider value={handlers}>
      <AnswerBody text={text} />
    </CitationContext.Provider>
  );
}

/**
 * 没有出处的回答，公司文档助手用。它是照着别人写的文档写的，网址可能是文档里塞进来的，所以只当文字显示。
 */
export function AnswerMarkdown({ text }: { text: string }) {
  return (
    <CitationContext.Provider value={PLAIN}>
      <AnswerBody text={text} />
    </CitationContext.Provider>
  );
}

function AnswerBody({ text }: { text: string }) {
  return (
    <Streamdown
      mode="static"
      parseIncompleteMarkdown={false}
      className="text-ui-base leading-[1.75] tracking-wide [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
      components={ANSWER_COMPONENTS}
      plugins={ANSWER_PLUGINS}
      controls={STREAMDOWN_CONTROLS}
      linkSafety={LINK_SAFETY}
    >
      {text}
    </Streamdown>
  );
}

function AnswerLink({ href, children }: NodeProps<"a">) {
  const { intl } = useMcodeIntl();
  const links = useLibraryLinks();
  const { citations, onOpen, isPlain } = useContext(CitationContext);
  const target = parseLibraryCitationHref(href);
  if (target) {
    const citation = citations.find((item) => item.index === target.index);
    // 出处只以服务给出的列表为准，对不上的编号按普通文字显示。
    if (!citation) return <span>{children}</span>;
    const source = citationSourceLabel(citation);
    const hint = citation.verified
      ? source
      : `${source}\n${intl.formatMessage({ id: "library.citation.unverified" })}`;
    return (
      <ControlHintTooltip title={hint}>
        <button
          type="button"
          data-testid={TID_LIBRARY_CITATION}
          data-citation-index={citation.index}
          aria-label={intl.formatMessage(
            { id: "library.citation.open" },
            { index: citation.index, source },
          )}
          className={cn(
            "mx-0.5 inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-md border bg-tag px-1 align-text-bottom text-ui-xs leading-none tracking-normal tabular-nums text-foreground-subtle transition-colors outline-none hover:bg-selected hover:text-foreground focus-visible:ring-2 focus-visible:ring-input-border-focused",
            citation.verified ? "border-transparent" : "border-dashed border-border-hover",
          )}
          onClick={() => onOpen(citation)}
        >
          {citation.index}
        </button>
      </ControlHintTooltip>
    );
  }
  if (!href || !/^https?:/iu.test(href)) return <span>{children}</span>;
  // 字面写的和真正的地址不一样时，把地址也写出来。
  if (isPlain) {
    const isSame = typeof children === "string" && children.trim() === href;
    return (
      <span className="wrap-anywhere">
        {children}
        {isSame ? null : ` (${href})`}
      </span>
    );
  }
  return (
    <button
      type="button"
      title={href}
      className="wrap-anywhere inline text-left font-medium text-icon-blue outline-none hover:underline focus-visible:underline"
      onClick={() => links.openUrl(href)}
    >
      {children}
    </button>
  );
}

function AnswerCode({ children, className, node: _node, ...props }: NodeProps<"code">) {
  if ("data-block" in props)
    return (
      <pre className="my-4 overflow-x-auto rounded-xl border border-border bg-card p-3 font-mono text-ui-sm">
        <code>{children}</code>
      </pre>
    );
  return (
    <code
      className={cn(
        "mx-0.5 rounded-md bg-markdown-inline-code/50 px-1.5 py-0.5 font-mono text-ui-sm",
        className,
      )}
    >
      {children}
    </code>
  );
}

const heading = (className: string) =>
  function AnswerHeading({ children }: { children?: ReactNode }) {
    // 页面自己有标题层级，答案里的标题统一降为段内小标题。
    return <h4 className={cn("mt-5 mb-2 font-semibold text-foreground", className)}>{children}</h4>;
  };
const LargeHeading = heading("text-ui-lg");
const SmallHeading = heading("text-ui-base");

const LINK_SAFETY = { enabled: false } as const;
const ANSWER_PLUGINS = { cjk };
const ANSWER_COMPONENTS = {
  a: AnswerLink,
  code: AnswerCode,
  img: ({ alt }: NodeProps<"img">) => (alt ? <span>{alt}</span> : null),
  h1: LargeHeading,
  h2: LargeHeading,
  h3: SmallHeading,
  h4: SmallHeading,
  h5: SmallHeading,
  h6: SmallHeading,
  strong: ({ children }: NodeProps<"strong">) => (
    <strong className="font-medium">{children}</strong>
  ),
  blockquote: MarkdownBlockquote,
  li: MarkdownListItem,
  ol: MarkdownOrderedList,
  ul: MarkdownUnorderedList,
  table: MarkdownTable,
  tbody: MarkdownTableBody,
  td: MarkdownTableCell,
  th: MarkdownTableHead,
  thead: MarkdownTableHeader,
  tr: MarkdownTableRow,
};
