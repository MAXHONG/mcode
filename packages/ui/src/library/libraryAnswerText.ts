import {
  LIBRARY_LIMITS,
  parseLibraryCitationHref,
  type LibraryCitation,
  type LibraryTurn,
} from "@mcode/shared";
import type { IntlInstance } from "@/i18n/IntlProvider.js";

const MAX_RULE_SOURCES = 2;

export function citationSourceLabel(citation: Pick<LibraryCitation, "title" | "section">): string {
  return citation.section ? `${citation.title} › ${citation.section}` : citation.title;
}

/** 复制出去后站内链接打不开：编号保留成 [1]，并在末尾写明每个编号的文档和章节。 */
export function buildAnswerCopyText(turn: LibraryTurn, intl: IntlInstance): string {
  const body = turn.answer.replace(/\[[^\]]*\]\((#[^)\s]+)\)/gu, (link, href: string) => {
    const target = parseLibraryCitationHref(href);
    return target ? `[${target.index}]` : link;
  });
  if (turn.citations.length === 0) return body;
  const sources = turn.citations.map(
    (citation) => `[${citation.index}] ${citationSourceLabel(citation)}`,
  );
  return `${body}\n\n${intl.formatMessage({ id: "library.citation.title" })}\n${sources.join("\n")}`;
}

/** 口径草稿写明“这类问题以哪份文档为准”，由用户改成固定说法。 */
export function buildRuleDraft(turn: LibraryTurn, intl: IntlInstance): string {
  const question = turn.question.trim();
  const titles = [...new Set(turn.citations.map((citation) => citation.title))];
  const source = titles
    .slice(0, MAX_RULE_SOURCES)
    .map((title) => intl.formatMessage({ id: "library.rule.source" }, { title }))
    .join(intl.formatMessage({ id: "common.listSeparator" }));
  const draft = source
    ? intl.formatMessage({ id: "library.rule.draftWithSource" }, { question, source })
    : intl.formatMessage({ id: "library.rule.draft" }, { question });
  return draft.slice(0, LIBRARY_LIMITS.maxRuleChars);
}
