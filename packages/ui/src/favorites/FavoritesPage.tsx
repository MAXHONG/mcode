import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeftIcon,
  BookmarkIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  FileCode2Icon,
  FileTextIcon,
  FolderCogIcon,
  FolderOpenIcon,
  PencilIcon,
  PinIcon,
  RotateCcwIcon,
  SearchIcon,
  SendIcon,
  TagIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  formatFavoritesBundleExport,
  formatSingleAnswerExport,
  normalizeFavoriteTags,
  type ExportFormat,
  type FavoriteEntry,
  type FavoriteTagStat,
} from "@mcode/shared";
import { MessageResponse } from "@/components/ai-elements/message.js";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import type { FavoritesPageProps } from "./contract.js";
import { exportTextToFile } from "./exportFile.js";

function formatShortDate(ts: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 16).replace("T", " ");
  }
}

export function FavoritesPage({ onUseInNewTask, isDesktop = false }: FavoritesPageProps) {
  const { intl } = useMcodeIntl();
  const platform = useOptionalPlatform();
  const favoritesService = useOptionalServices()?.favoritesService;

  const [items, setItems] = useState<FavoriteEntry[]>([]);
  const [allTags, setAllTags] = useState<FavoriteTagStat[]>([]);
  const [storageDir, setStorageDir] = useState("");
  const [defaultStorageDir, setDefaultStorageDir] = useState("");
  const [isCustomDir, setIsCustomDir] = useState(false);
  const [loading, setLoading] = useState(true);

  const [query, setQuery] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 编辑态局部草稿
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editTagsInput, setEditTagsInput] = useState("");
  const [editNote, setEditNote] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // 自定义目录弹窗
  const [dirDialogOpen, setDirDialogOpen] = useState(false);
  const [dirInput, setDirInput] = useState("");

  const loadFavorites = useCallback(async () => {
    if (!favoritesService) {
      setLoading(false);
      return;
    }
    try {
      const res = await favoritesService.list({
        ...(query.trim() ? { query: query.trim() } : {}),
        ...(selectedTags.length > 0 ? { tags: selectedTags } : {}),
        ...(pinnedOnly ? { pinnedOnly: true } : {}),
      });
      setItems(res.items);
      setAllTags(res.allTags);
      setStorageDir(res.storageDir);
      setDefaultStorageDir(res.defaultStorageDir);
      setIsCustomDir(res.isCustomDir);
      setSelectedId((current) => {
        if (current && res.items.some((item) => item.id === current)) return current;
        return res.items[0]?.id ?? null;
      });
    } catch (error) {
      toast(
        error instanceof Error
          ? error.message
          : intl.formatMessage({ id: "favorites.toast.loadFailed" }),
        { variant: "warning" },
      );
    } finally {
      setLoading(false);
    }
  }, [favoritesService, intl, pinnedOnly, query, selectedTags]);

  useEffect(() => {
    void loadFavorites();
  }, [loadFavorites]);

  const selectedEntry = useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId],
  );

  useEffect(() => {
    setEditing(false);
  }, [selectedId]);

  const toggleTagFilter = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  };

  const handleStartEdit = () => {
    if (!selectedEntry) return;
    setEditTitle(selectedEntry.title);
    setEditContent(selectedEntry.content);
    setEditTagsInput(selectedEntry.tags.join(", "));
    setEditNote(selectedEntry.note ?? "");
    setEditing(true);
  };

  const handleSaveEdit = async () => {
    if (!favoritesService || !selectedEntry || savingEdit) return;
    setSavingEdit(true);
    try {
      const nextTags = normalizeFavoriteTags(editTagsInput.split(/[,，]/u));
      await favoritesService.update({
        id: selectedEntry.id,
        title: editTitle.trim(),
        content: editContent,
        tags: nextTags,
        note: editNote.trim(),
      });
      setEditing(false);
      await loadFavorites();
      toast(intl.formatMessage({ id: "favorites.toast.saved" }), { variant: "success" });
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { variant: "warning" });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleTogglePin = async (entry: FavoriteEntry) => {
    if (!favoritesService) return;
    await favoritesService.update({ id: entry.id, pinned: !entry.pinned });
    await loadFavorites();
  };

  const handleRemove = async (entry: FavoriteEntry) => {
    if (!favoritesService) return;
    const res = await favoritesService.remove(entry.id);
    if (!res.removed) return;
    await loadFavorites();
    toast(intl.formatMessage({ id: "favorites.toast.removed" }), {
      durationMs: 5000,
      actionLabel: intl.formatMessage({ id: "favorites.action.undo" }),
      onAction: () => {
        void favoritesService.restore(entry.id).then(async (restored) => {
          if (restored) {
            await loadFavorites();
            setSelectedId(restored.id);
            toast(intl.formatMessage({ id: "favorites.toast.restored" }), { variant: "success" });
          }
        });
      },
    });
  };

  const handleCopy = async (entry: FavoriteEntry) => {
    try {
      await navigator.clipboard.writeText(entry.content);
      setCopiedId(entry.id);
      window.setTimeout(() => setCopiedId((curr) => (curr === entry.id ? null : curr)), 1800);
    } catch {
      toast(intl.formatMessage({ id: "favorites.toast.copyFailed" }), { variant: "warning" });
    }
  };

  const handleExportSingle = async (entry: FavoriteEntry, format: ExportFormat) => {
    const formatted = formatSingleAnswerExport({
      title: entry.title,
      content: entry.content,
      format,
      source: entry.source,
      tags: entry.tags,
      note: entry.note,
      createdAt: entry.createdAt,
    });
    const res = await exportTextToFile(platform, {
      filename: formatted.filename,
      text: formatted.text,
      mimeType: format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8",
    });
    if (res.cancelled) return;
    if (res.ok) {
      toast(
        intl.formatMessage({ id: "favorites.toast.exported" }, { filename: formatted.filename }),
        { variant: "success" },
      );
    } else {
      toast(intl.formatMessage({ id: "favorites.toast.exportFailed" }), { variant: "warning" });
    }
  };

  const handleExportBundle = async (format: ExportFormat) => {
    if (items.length === 0) return;
    const titleSuffix = selectedTags.length > 0 ? `-${selectedTags.join("-")}` : "";
    const bundleTitle = `Mcode收藏夹${titleSuffix}`;
    const formatted = formatFavoritesBundleExport({
      bundleTitle,
      entries: items,
      format,
    });
    const res = await exportTextToFile(platform, {
      filename: formatted.filename,
      text: formatted.text,
      mimeType: format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8",
    });
    if (res.cancelled) return;
    if (res.ok) {
      toast(
        intl.formatMessage({ id: "favorites.toast.exported" }, { filename: formatted.filename }),
        { variant: "success" },
      );
    } else {
      toast(intl.formatMessage({ id: "favorites.toast.exportFailed" }), { variant: "warning" });
    }
  };

  const handleOpenStorageDir = async () => {
    if (!storageDir) return;
    if (platform?.openInFileManager) {
      await platform.openInFileManager(storageDir);
    } else {
      toast(storageDir);
    }
  };

  const handlePickCustomDir = async () => {
    if (isDesktop && platform?.selectDirectory) {
      const picked = await platform.selectDirectory();
      if (!picked || !favoritesService) return;
      await favoritesService.setStorageDir(picked);
      await loadFavorites();
      toast(intl.formatMessage({ id: "favorites.toast.storageDirUpdated" }), {
        variant: "success",
      });
      return;
    }
    setDirInput(storageDir);
    setDirDialogOpen(true);
  };

  const handleSaveCustomDirInput = async (nextDir: string | null) => {
    if (!favoritesService) return;
    try {
      await favoritesService.setStorageDir(nextDir);
      setDirDialogOpen(false);
      await loadFavorites();
      toast(intl.formatMessage({ id: "favorites.toast.storageDirUpdated" }), {
        variant: "success",
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { variant: "warning" });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {/* 顶部工具栏 */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <BookmarkIcon className="size-4 shrink-0 text-primary" />
          <h1 className="text-ui-lg font-semibold text-foreground">
            {intl.formatMessage({ id: "favorites.page.title" })}
          </h1>
          <span className="rounded-md bg-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
            {items.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-56 max-sm:w-full">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-foreground-subtlest" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={intl.formatMessage({ id: "favorites.page.searchPlaceholder" })}
              className="h-8 pl-8 pr-7 text-ui-sm"
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtlest hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            ) : null}
          </div>

          <Button
            type="button"
            variant={pinnedOnly ? "secondary" : "outline"}
            size="sm"
            className="h-8 gap-1.5"
            onClick={() => setPinnedOnly((prev) => !prev)}
          >
            <PinIcon className="size-3.5" />
            {intl.formatMessage({ id: "favorites.filter.pinnedOnly" })}
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5"
                disabled={items.length === 0}
              >
                <DownloadIcon className="size-3.5" />
                {intl.formatMessage({ id: "favorites.action.exportBundle" })}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void handleExportBundle("md")}>
                <FileCode2Icon className="mr-2 size-3.5 text-foreground-subtle" />
                {intl.formatMessage({ id: "favorites.export.markdown" })}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleExportBundle("txt")}>
                <FileTextIcon className="mr-2 size-3.5 text-foreground-subtle" />
                {intl.formatMessage({ id: "favorites.export.plainText" })}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {isDesktop && storageDir ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 text-foreground-subtle"
              onClick={() => void handleOpenStorageDir()}
            >
              <FolderOpenIcon className="size-3.5" />
              {intl.formatMessage({ id: "favorites.action.openFolder" })}
            </Button>
          ) : null}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 text-foreground-subtle"
            onClick={() => void handlePickCustomDir()}
          >
            <FolderCogIcon className="size-3.5" />
            {intl.formatMessage({ id: "favorites.action.changeFolder" })}
          </Button>
        </div>
      </header>

      {/* 标签筛选栏 + 本地目录提示 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface/40 px-5 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedTags([])}
            className={cn(
              "rounded-md px-2.5 py-1 text-ui-xs transition-colors",
              selectedTags.length === 0
                ? "bg-primary/15 font-medium text-primary"
                : "text-foreground-subtle hover:bg-hover hover:text-foreground",
            )}
          >
            {intl.formatMessage({ id: "favorites.filter.allTags" })}
          </button>
          {allTags.map((stat) => {
            const active = selectedTags.includes(stat.tag);
            return (
              <button
                key={stat.tag}
                type="button"
                onClick={() => toggleTagFilter(stat.tag)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-ui-xs transition-colors",
                  active
                    ? "border-primary/40 bg-primary/15 font-medium text-primary"
                    : "border-border bg-background text-foreground-subtle hover:bg-hover hover:text-foreground",
                )}
              >
                <TagIcon className="size-3" />
                {stat.tag}
                <span className="opacity-65">{stat.count}</span>
              </button>
            );
          })}
        </div>
        {storageDir ? (
          <div className="flex items-center gap-1.5 text-ui-xs text-foreground-subtlest">
            <span className="max-w-[320px] truncate" title={storageDir}>
              {storageDir}
            </span>
            {isCustomDir ? (
              <button
                type="button"
                className="inline-flex items-center gap-0.5 text-primary hover:underline"
                onClick={() => void handleSaveCustomDirInput(null)}
              >
                <RotateCcwIcon className="size-3" />
                {intl.formatMessage({ id: "favorites.action.resetFolder" })}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 主双栏区域 */}
      {loading ? (
        <div className="flex flex-1 items-center justify-center text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "favorites.page.loading" })}
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <BookmarkIcon className="size-8 text-foreground-subtlest" />
          <div className="text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "favorites.page.emptyTitle" })}
          </div>
          <p className="max-w-md text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "favorites.page.emptyDescription" })}
          </p>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[320px_minmax(0,1fr)]">
          {/* 左侧条目列表 */}
          <aside
            className={cn(
              "min-h-0 overflow-y-auto border-r border-border p-2.5",
              selectedEntry && "max-md:hidden",
            )}
          >
            <div className="flex flex-col gap-1.5">
              {items.map((entry) => {
                const active = entry.id === selectedEntry?.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setSelectedId(entry.id)}
                    className={cn(
                      "flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors",
                      active
                        ? "border-primary/40 bg-selected"
                        : "border-transparent hover:bg-hover",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="line-clamp-2 text-ui-sm font-medium text-foreground">
                        {entry.title}
                      </span>
                      {entry.pinned ? (
                        <PinIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                      ) : null}
                    </div>
                    <p className="line-clamp-2 text-ui-xs text-foreground-subtle">
                      {entry.note || entry.content.slice(0, 120)}
                    </p>
                    {entry.tags.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {entry.tags.slice(0, 4).map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-foreground-subtle"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <div className="flex items-center justify-between gap-2 text-[11px] text-foreground-subtlest">
                      <span className="truncate">
                        {entry.source?.projectName ?? intl.formatMessage({ id: "favorites.source.local" })}
                      </span>
                      <span className="shrink-0">{formatShortDate(entry.updatedAt)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* 右侧详情与编辑区 */}
          <section className="flex min-h-0 flex-col">
            {selectedEntry ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="md:hidden"
                      onClick={() => setSelectedId(null)}
                    >
                      <ArrowLeftIcon className="size-4" />
                    </Button>
                    <div className="min-w-0">
                      <h2 className="truncate text-ui-base font-semibold text-foreground">
                        {selectedEntry.title}
                      </h2>
                      <div className="flex flex-wrap items-center gap-2 text-ui-xs text-foreground-subtlest">
                        {selectedEntry.source?.projectName ? (
                          <span>
                            {intl.formatMessage(
                              { id: "favorites.source.fromProject" },
                              { project: selectedEntry.source.projectName },
                            )}
                          </span>
                        ) : null}
                        {selectedEntry.source?.sessionTitle ? (
                          <span className="truncate">· {selectedEntry.source.sessionTitle}</span>
                        ) : null}
                        <span>· {formatShortDate(selectedEntry.updatedAt)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {onUseInNewTask ? (
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        className="h-8 gap-1.5"
                        onClick={() => onUseInNewTask(selectedEntry)}
                      >
                        <SendIcon className="size-3.5" />
                        {intl.formatMessage({ id: "favorites.action.useInNewTask" })}
                      </Button>
                    ) : null}

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 gap-1.5"
                      onClick={() => void handleCopy(selectedEntry)}
                    >
                      {copiedId === selectedEntry.id ? (
                        <CheckIcon className="size-3.5 text-success" />
                      ) : (
                        <CopyIcon className="size-3.5" />
                      )}
                      {intl.formatMessage({ id: "favorites.action.copy" })}
                    </Button>

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5">
                          <DownloadIcon className="size-3.5" />
                          {intl.formatMessage({ id: "favorites.action.export" })}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onSelect={() => void handleExportSingle(selectedEntry, "md")}
                        >
                          <FileCode2Icon className="mr-2 size-3.5 text-foreground-subtle" />
                          {intl.formatMessage({ id: "favorites.export.markdown" })}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => void handleExportSingle(selectedEntry, "txt")}
                        >
                          <FileTextIcon className="mr-2 size-3.5 text-foreground-subtle" />
                          {intl.formatMessage({ id: "favorites.export.plainText" })}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={intl.formatMessage({ id: "favorites.action.pin" })}
                      className={cn(selectedEntry.pinned && "text-primary")}
                      onClick={() => void handleTogglePin(selectedEntry)}
                    >
                      <PinIcon className="size-4" />
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={intl.formatMessage({ id: "favorites.action.edit" })}
                      onClick={handleStartEdit}
                    >
                      <PencilIcon className="size-4" />
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={intl.formatMessage({ id: "favorites.action.delete" })}
                      className="text-foreground-subtle hover:text-destructive"
                      onClick={() => void handleRemove(selectedEntry)}
                    >
                      <Trash2Icon className="size-4" />
                    </Button>
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
                  {editing ? (
                    <div className="flex flex-col gap-3.5">
                      <label className="flex flex-col gap-1">
                        <span className="text-ui-xs font-medium text-foreground-subtle">
                          {intl.formatMessage({ id: "favorites.field.title" })}
                        </span>
                        <Input
                          value={editTitle}
                          onChange={(event) => setEditTitle(event.target.value)}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-ui-xs font-medium text-foreground-subtle">
                          {intl.formatMessage({ id: "favorites.field.tags" })}
                        </span>
                        <Input
                          value={editTagsInput}
                          onChange={(event) => setEditTagsInput(event.target.value)}
                          placeholder={intl.formatMessage({ id: "favorites.field.tagsPlaceholder" })}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-ui-xs font-medium text-foreground-subtle">
                          {intl.formatMessage({ id: "favorites.field.note" })}
                        </span>
                        <Input
                          value={editNote}
                          onChange={(event) => setEditNote(event.target.value)}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-ui-xs font-medium text-foreground-subtle">
                          {intl.formatMessage({ id: "favorites.field.content" })}
                        </span>
                        <Textarea
                          value={editContent}
                          onChange={(event) => setEditContent(event.target.value)}
                          rows={14}
                          className="font-mono text-ui-sm"
                        />
                      </label>
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={savingEdit}
                          onClick={() => setEditing(false)}
                        >
                          {intl.formatMessage({ id: "common.cancel" })}
                        </Button>
                        <Button
                          type="button"
                          disabled={savingEdit}
                          onClick={() => void handleSaveEdit()}
                        >
                          {intl.formatMessage({ id: "favorites.action.save" })}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-4">
                      {selectedEntry.tags.length > 0 || selectedEntry.note ? (
                        <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface/60 p-3">
                          {selectedEntry.tags.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {selectedEntry.tags.map((tag) => (
                                <span
                                  key={tag}
                                  className="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-ui-xs text-foreground"
                                >
                                  <TagIcon className="size-3 text-foreground-subtle" />
                                  {tag}
                                </span>
                              ))}
                            </div>
                          ) : null}
                          {selectedEntry.note ? (
                            <p className="text-ui-xs text-foreground-subtle">
                              {selectedEntry.note}
                            </p>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="prose-sm max-w-none">
                        <MessageResponse>{selectedEntry.content}</MessageResponse>
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </section>
        </div>
      )}

      {/* Web 端自定义本地存储目录弹窗 */}
      <Dialog open={dirDialogOpen} onOpenChange={setDirDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{intl.formatMessage({ id: "favorites.action.changeFolder" })}</DialogTitle>
            <DialogDescription>
              {intl.formatMessage(
                { id: "favorites.storage.dialogDescription" },
                { defaultDir: defaultStorageDir },
              )}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={dirInput}
            onChange={(event) => setDirInput(event.target.value)}
            placeholder={defaultStorageDir}
          />
          <DialogFooter className="flex items-center justify-between gap-2 sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              onClick={() => void handleSaveCustomDirInput(null)}
            >
              {intl.formatMessage({ id: "favorites.action.resetFolder" })}
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => setDirDialogOpen(false)}>
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                type="button"
                onClick={() => void handleSaveCustomDirInput(dirInput.trim() || null)}
              >
                {intl.formatMessage({ id: "favorites.action.save" })}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
