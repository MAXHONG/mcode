import { PinIcon, SearchXIcon } from "lucide-react";
import type { FavoriteEntry, FavoriteTagStat } from "@mcode/shared";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl, useRelativeTime } from "@/i18n/IntlProvider.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { buildFavoriteExcerpt, formatFavoriteDateTime } from "./favoritesFormat.js";

const MAX_LIST_TAGS = 3;

/**
 * 列表栏自包含「搜索 + 仅看置顶 + 标签筛选 + 条目列表」。
 * 修复原因：搜索框原本固定 w-56 放在页头，placeholder 被截断；筛选按钮与导出、目录按钮挤成一行。
 */
export function FavoritesListPane({
  className,
  items,
  allTags,
  query,
  onQueryChange,
  pinnedOnly,
  onPinnedOnlyChange,
  selectedTags,
  onToggleTag,
  onClearTags,
  onClearFilters,
  selectedId,
  onSelect,
}: {
  className?: string;
  items: readonly FavoriteEntry[];
  allTags: readonly FavoriteTagStat[];
  query: string;
  onQueryChange: (value: string) => void;
  pinnedOnly: boolean;
  onPinnedOnlyChange: (value: boolean) => void;
  selectedTags: readonly string[];
  onToggleTag: (tag: string) => void;
  onClearTags: () => void;
  onClearFilters: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const { intl } = useMcodeIntl();
  const pinnedToggleLabel = intl.formatMessage({
    id: pinnedOnly ? "favorites.filter.showAll" : "favorites.filter.pinnedOnly",
  });

  return (
    <aside
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col @3xl/favorites:w-80 @3xl/favorites:flex-none @3xl/favorites:border-r @3xl/favorites:border-border",
        className,
      )}
    >
      <div className="flex shrink-0 flex-col gap-2 px-3 pt-3 pb-2">
        <div className="flex items-center gap-1.5">
          <SettingsSearchInput
            data-testid="favorites-search"
            containerClassName="min-w-0 flex-1"
            className="h-8 rounded-lg compact-web:text-mobile-input-safe"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onClear={() => onQueryChange("")}
            clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
            placeholder={intl.formatMessage({ id: "favorites.page.searchPlaceholder" })}
            aria-label={intl.formatMessage({ id: "favorites.page.searchPlaceholder" })}
          />
          <ControlHintTooltip title={pinnedToggleLabel}>
            <Button
              type="button"
              variant={pinnedOnly ? "secondary" : "ghost"}
              size="icon-lg"
              aria-pressed={pinnedOnly}
              aria-label={intl.formatMessage({ id: "favorites.filter.pinnedOnly" })}
              data-testid="favorites-pinned-toggle"
              className={cn(pinnedOnly ? "text-primary" : "text-foreground-subtle")}
              onClick={() => onPinnedOnlyChange(!pinnedOnly)}
            >
              <PinIcon className="size-4" aria-hidden="true" />
            </Button>
          </ControlHintTooltip>
        </div>
        {allTags.length > 0 ? (
          <div
            role="group"
            aria-label={intl.formatMessage({ id: "favorites.filter.tagsLabel" })}
            className="-mx-3 flex gap-1 overflow-x-auto px-3 scrollbar-hide"
          >
            <TagChip
              label={intl.formatMessage({ id: "favorites.filter.allTags" })}
              tag=""
              active={selectedTags.length === 0}
              onClick={onClearTags}
            />
            {allTags.map((stat) => (
              <TagChip
                key={stat.tag}
                label={stat.tag}
                tag={stat.tag}
                count={stat.count}
                active={selectedTags.includes(stat.tag)}
                onClick={() => onToggleTag(stat.tag)}
              />
            ))}
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
            <SearchXIcon className="size-5 text-foreground-subtlest" aria-hidden="true" />
            <div className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "favorites.list.noMatchTitle" })}
            </div>
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "favorites.list.noMatchDescription" })}
            </p>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="mt-1"
              data-testid="favorites-clear-filters"
              onClick={onClearFilters}
            >
              {intl.formatMessage({ id: "favorites.filter.clear" })}
            </Button>
          </div>
        ) : (
          <ul className="flex flex-col gap-1">
            {items.map((entry) => (
              <li key={entry.id}>
                <FavoriteListItem
                  entry={entry}
                  active={entry.id === selectedId}
                  onSelect={onSelect}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

function TagChip({
  label,
  tag,
  count,
  active,
  onClick,
}: {
  label: string;
  tag: string;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      data-testid="favorites-tag-filter"
      data-tag={tag}
      onClick={onClick}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-ui-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
        active
          ? "bg-primary/15 font-medium text-primary"
          : "bg-secondary text-foreground-subtle hover:bg-hover hover:text-foreground",
      )}
    >
      {label}
      {typeof count === "number" ? <span className="tabular-nums opacity-70">{count}</span> : null}
    </button>
  );
}

function FavoriteListItem({
  entry,
  active,
  onSelect,
}: {
  entry: FavoriteEntry;
  active: boolean;
  onSelect: (id: string) => void;
}) {
  const { intl, locale } = useMcodeIntl();
  const formatRelative = useRelativeTime();
  const excerpt = buildFavoriteExcerpt(entry.note, entry.content);
  const visibleTags = entry.tags.slice(0, MAX_LIST_TAGS);
  const hiddenTagCount = entry.tags.length - visibleTags.length;
  const projectLabel =
    entry.source?.projectName ?? intl.formatMessage({ id: "favorites.source.local" });

  return (
    <button
      type="button"
      data-testid="favorites-list-item"
      data-favorite-id={entry.id}
      aria-current={active ? "true" : undefined}
      onClick={() => onSelect(entry.id)}
      className={cn(
        "flex w-full flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
        active ? "border-border bg-selected" : "border-transparent hover:bg-hover",
      )}
    >
      <div className="flex items-start gap-2">
        <span className="line-clamp-2 min-w-0 flex-1 text-ui-sm font-medium text-foreground">
          {entry.title}
        </span>
        {entry.pinned ? (
          <PinIcon
            className="mt-0.5 size-3 shrink-0 text-primary"
            aria-label={intl.formatMessage({ id: "favorites.list.pinned" })}
          />
        ) : null}
      </div>
      {excerpt ? <p className="line-clamp-2 text-ui-xs text-foreground-subtle">{excerpt}</p> : null}
      {visibleTags.length > 0 ? (
        <div className="flex min-w-0 flex-wrap gap-1">
          {visibleTags.map((tag) => (
            <span
              key={tag}
              className="max-w-full truncate rounded-md bg-tag px-1.5 text-ui-xs leading-5 text-foreground-subtle"
            >
              #{tag}
            </span>
          ))}
          {hiddenTagCount > 0 ? (
            <span className="rounded-md bg-tag px-1.5 text-ui-xs leading-5 tabular-nums text-foreground-subtle">
              +{hiddenTagCount}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-w-0 items-center gap-1 text-ui-xs text-foreground-subtlest">
        <span className="truncate">{projectLabel}</span>
        <span aria-hidden="true">·</span>
        <span className="shrink-0" title={formatFavoriteDateTime(entry.updatedAt, locale)}>
          {formatRelative(entry.updatedAt)}
        </span>
      </div>
    </button>
  );
}
