import { SearchXIcon, StarIcon } from "lucide-react";
import type { LibraryListItem, LibraryListResult } from "@mcode/shared";
import {
  TID_LIBRARY_CLEAR_FILTERS,
  TID_LIBRARY_DOCUMENT_ITEM,
  TID_LIBRARY_DOCUMENT_SOURCE,
  TID_LIBRARY_LOAD_MORE,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty } from "@/panel-kit/index.js";
import { libraryLocationLabel, splitLibraryQuery } from "./libraryFormat.js";
import { LibraryHighlight, LibraryStatusChip } from "./LibraryParts.js";
import { useLibraryProductName } from "./useLibraryProductName.js";

const MAX_MATCHES = 2;

export function LibraryDocumentList({
  result,
  query,
  sourceScopeId,
  loading,
  selectedId,
  onSelect,
  onLoadMore,
  onClearFilters,
}: {
  result: LibraryListResult;
  query: string;
  /** 正在按哪个知识库筛选。 */
  sourceScopeId: string | null;
  loading: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onLoadMore: () => void;
  onClearFilters: () => void;
}) {
  const { intl } = useMcodeIntl();
  const productName = useLibraryProductName();
  const terms = splitLibraryQuery(query);
  // 同一篇可能在几个知识库里：正在筛选其中一个时显示那一个。
  const sourceOf = ({ remote }: LibraryListItem) => {
    if (!remote) return null;
    const location =
      remote.locations.find(({ scopeId }) => scopeId === sourceScopeId) ?? remote.locations[0];
    return [productName(remote.connector), location ? libraryLocationLabel(location) : null]
      .filter(Boolean)
      .join(" · ");
  };

  if (result.items.length === 0) {
    return (
      <PanelEmpty
        icon={SearchXIcon}
        title={intl.formatMessage({ id: "library.documents.noMatch" })}
        description={
          query ? intl.formatMessage({ id: "library.documents.noMatchHint" }) : undefined
        }
      >
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="mt-1"
          data-testid={TID_LIBRARY_CLEAR_FILTERS}
          onClick={onClearFilters}
        >
          {intl.formatMessage({ id: "library.filter.clear" })}
        </Button>
      </PanelEmpty>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" aria-busy={loading}>
      <ul className="flex flex-col gap-1">
        {result.items.map((item) => (
          <li key={item.id}>
            <DocumentListItem
              item={item}
              source={sourceOf(item)}
              terms={terms}
              active={item.id === selectedId}
              onSelect={onSelect}
            />
          </li>
        ))}
      </ul>
      {result.items.length < result.total ? (
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="mt-1 w-full text-foreground-subtle"
          disabled={loading}
          data-testid={TID_LIBRARY_LOAD_MORE}
          onClick={onLoadMore}
        >
          {intl.formatMessage(
            { id: "library.documents.loadMore" },
            { count: result.total - result.items.length },
          )}
        </Button>
      ) : null}
    </div>
  );
}

function DocumentListItem({
  item,
  source,
  terms,
  active,
  onSelect,
}: {
  item: LibraryListItem;
  /** 在线文档来自哪个产品的哪个知识库。 */
  source: string | null;
  terms: readonly string[];
  active: boolean;
  onSelect: (id: string) => void;
}) {
  const { intl } = useMcodeIntl();
  const meta = [
    item.date?.text,
    item.department,
    item.docType,
    item.pointCount > 0
      ? intl.formatMessage({ id: "library.documents.pointCount" }, { count: item.pointCount })
      : null,
  ].filter((value): value is string => Boolean(value));

  return (
    <button
      type="button"
      data-testid={TID_LIBRARY_DOCUMENT_ITEM}
      data-document-id={item.id}
      aria-current={active ? "true" : undefined}
      onClick={() => onSelect(item.id)}
      className={cn(
        "flex w-full flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
        active ? "border-border bg-selected" : "border-transparent hover:bg-hover",
      )}
    >
      <span className="flex w-full items-start gap-2">
        <span className="line-clamp-2 min-w-0 flex-1 break-words text-ui-base font-medium text-foreground">
          <LibraryHighlight text={item.title} terms={terms} />
        </span>
        {item.starred ? (
          <StarIcon
            className="mt-1 size-3.5 shrink-0 fill-current text-primary"
            role="img"
            aria-label={intl.formatMessage({ id: "library.filter.status.starred" })}
          />
        ) : null}
        <LibraryStatusChip document={item} />
      </span>
      {meta.length > 0 ? (
        <span className="line-clamp-1 text-ui-sm text-foreground-subtle">{meta.join(" · ")}</span>
      ) : null}
      {source ? (
        <span
          className="line-clamp-1 break-all text-ui-sm text-foreground-subtle"
          title={source}
          data-testid={TID_LIBRARY_DOCUMENT_SOURCE}
        >
          {source}
        </span>
      ) : null}
      {item.matches.slice(0, MAX_MATCHES).map((match, index) => (
        <span
          key={`${index}:${match.text}`}
          className="flex w-full flex-col gap-0.5 border-l-2 border-border pl-2 text-ui-sm text-foreground-subtle"
        >
          {match.section ? (
            <span className="truncate text-foreground-subtlest">{match.section}</span>
          ) : null}
          <span className="line-clamp-2 break-words">
            <LibraryHighlight text={match.text} terms={terms} />
          </span>
        </span>
      ))}
      {item.matches.length > MAX_MATCHES ? (
        <span className="text-ui-sm text-foreground-subtlest">
          {intl.formatMessage(
            { id: "library.documents.moreMatches" },
            { count: item.matches.length - MAX_MATCHES },
          )}
        </span>
      ) : null}
    </button>
  );
}
