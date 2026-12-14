import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkIcon,
  ChevronDownIcon,
  DownloadIcon,
  FileCode2Icon,
  FileTextIcon,
  MousePointerClickIcon,
} from "lucide-react";
import {
  formatFavoritesBundleExport,
  formatSingleAnswerExport,
  type ExportFormat,
  type FavoriteEntry,
  type FavoriteTagStat,
} from "@mcode/shared";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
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
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { logger } from "@/logger.js";
import type { FavoritesPageProps } from "./contract.js";
import { exportTextToFile } from "./exportFile.js";
import { FavoriteDetailPane, type FavoriteEditPayload } from "./FavoriteDetailPane.js";
import { FavoritesListPane } from "./FavoritesListPane.js";
import { FavoritesStorageMenu } from "./FavoritesStorageMenu.js";
import {
  buildFavoriteExportLabels,
  errorMessageOf,
  exportMimeType,
  isFavoritesChannelUnavailableError,
} from "./favoritesFormat.js";
import { useFavoriteIndexStore, useFavoritesService } from "./useFavoriteIndex.js";

const COPIED_FEEDBACK_MS = 1800;

/**
 * 收藏夹主视图。数据唯一所有者是 favoritesService；本组件只持有筛选条件、选中项与弹窗等局部态。
 * 布局按容器宽度（@container/favorites，48rem）在双栏与单栏之间切换，侧栏展开 / 收起都适配。
 * 布局合同见 docs/favorites/2026-12-09-favorites-and-export-spec.md §4。
 */
export function FavoritesPage({ onUseInNewTask, isDesktop = false }: FavoritesPageProps) {
  const { intl } = useMcodeIntl();
  const platform = useOptionalPlatform();
  const favoritesService = useFavoritesService();
  const indexStore = useFavoriteIndexStore();

  const [items, setItems] = useState<FavoriteEntry[]>([]);
  const [allTags, setAllTags] = useState<FavoriteTagStat[]>([]);
  const [storageDir, setStorageDir] = useState("");
  const [defaultStorageDir, setDefaultStorageDir] = useState("");
  const [isCustomDir, setIsCustomDir] = useState(false);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  const [query, setQuery] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // 单栏（窄容器）时是否展示详情；宽容器双栏下该值不影响布局。
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  const [savingEdit, setSavingEdit] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [dirDialogOpen, setDirDialogOpen] = useState(false);
  const [dirInput, setDirInput] = useState("");

  const requestSeqRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);

  const reportError = useCallback(
    (error: unknown, fallbackId: string) => {
      logger.warn("[favorites] 收藏夹操作失败", { error: errorMessageOf(error) });
      if (isFavoritesChannelUnavailableError(error)) {
        setUnavailable(true);
        indexStore?.markUnavailable();
        toast(intl.formatMessage({ id: "favorites.toast.unavailable" }), { variant: "warning" });
        return;
      }
      toast(errorMessageOf(error) ?? intl.formatMessage({ id: fallbackId }), {
        variant: "warning",
      });
    },
    [indexStore, intl],
  );

  const loadFavorites = useCallback(async () => {
    if (!favoritesService) {
      setLoading(false);
      return;
    }
    // 搜索输入会连续触发请求；只接受最后一次请求的结果，避免旧响应覆盖新筛选。
    const seq = ++requestSeqRef.current;
    try {
      const res = await favoritesService.list({
        ...(query.trim() ? { query: query.trim() } : {}),
        ...(selectedTags.length > 0 ? { tags: selectedTags } : {}),
        ...(pinnedOnly ? { pinnedOnly: true } : {}),
      });
      if (seq !== requestSeqRef.current) return;
      setUnavailable(false);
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
      if (seq !== requestSeqRef.current) return;
      reportError(error, "favorites.toast.loadFailed");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [favoritesService, pinnedOnly, query, reportError, selectedTags]);

  useEffect(() => {
    void loadFavorites();
  }, [loadFavorites]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  /** 写操作成功后：刷新本页列表，并让消息底部收藏按钮共享的索引同步失效。 */
  const afterMutation = useCallback(async () => {
    indexStore?.invalidate();
    await loadFavorites();
  }, [indexStore, loadFavorites]);

  const selectedEntry = useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId],
  );
  const hasActiveFilters = query.trim().length > 0 || selectedTags.length > 0 || pinnedOnly;

  const toggleTagFilter = useCallback((tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  }, []);

  const clearFilters = useCallback(() => {
    setQuery("");
    setSelectedTags([]);
    setPinnedOnly(false);
  }, []);

  const handleSelect = useCallback((id: string) => {
    setSelectedId(id);
    setMobileDetailOpen(true);
  }, []);

  const handleSaveEdit = async (entry: FavoriteEntry, payload: FavoriteEditPayload) => {
    if (!favoritesService || savingEdit) return false;
    setSavingEdit(true);
    try {
      await favoritesService.update({ id: entry.id, ...payload });
      await afterMutation();
      toast(intl.formatMessage({ id: "favorites.toast.saved" }), { variant: "success" });
      return true;
    } catch (error) {
      reportError(error, "favorites.toast.saveFailed");
      return false;
    } finally {
      setSavingEdit(false);
    }
  };

  const handleTogglePin = async (entry: FavoriteEntry) => {
    if (!favoritesService) return;
    try {
      await favoritesService.update({ id: entry.id, pinned: !entry.pinned });
      await afterMutation();
    } catch (error) {
      reportError(error, "favorites.toast.saveFailed");
    }
  };

  const handleRemove = async (entry: FavoriteEntry) => {
    if (!favoritesService) return;
    try {
      const res = await favoritesService.remove(entry.id);
      if (!res.removed) return;
      // 单栏下删除后回到列表，避免直接跳进另一条收藏的详情。
      setMobileDetailOpen(false);
      await afterMutation();
    } catch (error) {
      reportError(error, "favorites.toast.removeFailed");
      return;
    }
    toast(intl.formatMessage({ id: "favorites.toast.removed" }), {
      // 默认提示只显示文本，使用支持操作按钮的 info 才能点击「撤销」。
      variant: "info",
      durationMs: 5000,
      actionLabel: intl.formatMessage({ id: "favorites.action.undo" }),
      onAction: () => {
        void (async () => {
          try {
            const restored = await favoritesService.restore(entry.id);
            if (!restored) return;
            await afterMutation();
            setSelectedId(restored.id);
            toast(intl.formatMessage({ id: "favorites.toast.restored" }), { variant: "success" });
          } catch (error) {
            reportError(error, "favorites.toast.restoreFailed");
          }
        })();
      },
    });
  };

  const handleCopy = async (entry: FavoriteEntry) => {
    try {
      await navigator.clipboard.writeText(entry.content);
      setCopiedId(entry.id);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedId((curr) => (curr === entry.id ? null : curr));
        copiedTimerRef.current = null;
      }, COPIED_FEEDBACK_MS);
    } catch {
      toast(intl.formatMessage({ id: "favorites.toast.copyFailed" }), { variant: "warning" });
    }
  };

  const saveExport = async (
    formatted: { filename: string; text: string },
    format: ExportFormat,
  ) => {
    const res = await exportTextToFile(platform, {
      filename: formatted.filename,
      text: formatted.text,
      mimeType: exportMimeType(format),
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

  const handleExportSingle = (entry: FavoriteEntry, format: ExportFormat) =>
    saveExport(
      formatSingleAnswerExport({
        title: entry.title,
        content: entry.content,
        format,
        source: entry.source,
        tags: entry.tags,
        note: entry.note,
        createdAt: entry.createdAt,
        labels: buildFavoriteExportLabels(intl),
      }),
      format,
    );

  const handleExportBundle = (format: ExportFormat) => {
    if (items.length === 0) return;
    const baseTitle = intl.formatMessage({ id: "favorites.export.bundleFileTitle" });
    const titleSuffix = selectedTags.length > 0 ? `-${selectedTags.join("-")}` : "";
    return saveExport(
      formatFavoritesBundleExport({
        bundleTitle: `${baseTitle}${titleSuffix}`,
        entries: items,
        format,
        labels: buildFavoriteExportLabels(intl),
      }),
      format,
    );
  };

  const handleOpenStorageDir = async () => {
    if (!storageDir) return;
    try {
      if (platform?.openInFileManager) {
        await platform.openInFileManager(storageDir);
      } else {
        toast(storageDir);
      }
    } catch (error) {
      reportError(error, "favorites.toast.openFolderFailed");
    }
  };

  const handleCopyStoragePath = async () => {
    if (!storageDir) return;
    try {
      await navigator.clipboard.writeText(storageDir);
      toast(intl.formatMessage({ id: "favorites.toast.pathCopied" }), { variant: "success" });
    } catch {
      toast(intl.formatMessage({ id: "favorites.toast.copyFailed" }), { variant: "warning" });
    }
  };

  const applyStorageDir = async (nextDir: string | null) => {
    if (!favoritesService) return false;
    try {
      await favoritesService.setStorageDir(nextDir);
      await afterMutation();
      toast(intl.formatMessage({ id: "favorites.toast.storageDirUpdated" }), {
        variant: "success",
      });
      return true;
    } catch (error) {
      reportError(error, "favorites.toast.storageDirFailed");
      return false;
    }
  };

  const handlePickCustomDir = async () => {
    if (isDesktop && platform?.selectDirectory) {
      try {
        const picked = await platform.selectDirectory();
        if (picked) await applyStorageDir(picked);
      } catch (error) {
        reportError(error, "favorites.toast.storageDirFailed");
      }
      return;
    }
    setDirInput(storageDir);
    setDirDialogOpen(true);
  };

  const handleSaveDirDialog = async (nextDir: string | null) => {
    if (await applyStorageDir(nextDir)) setDirDialogOpen(false);
  };

  const showEmptyLibrary = !loading && !unavailable && items.length === 0 && !hasActiveFilters;
  const exportBundleLabel = intl.formatMessage({ id: "favorites.action.exportBundle" });

  return (
    <div
      className="@container/favorites flex h-full min-h-0 flex-1 flex-col bg-background text-foreground"
      data-testid="favorites-page"
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3 @xl/favorites:px-5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <BookmarkIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <h1 className="truncate text-ui-lg font-semibold text-foreground">
            {intl.formatMessage({ id: "favorites.page.title" })}
          </h1>
          <span
            className="shrink-0 rounded-md bg-tag px-1.5 text-ui-xs leading-5 tabular-nums text-foreground-subtle"
            aria-label={intl.formatMessage(
              { id: "favorites.page.countLabel" },
              { count: items.length },
            )}
          >
            {items.length}
          </span>
          <span className="hidden min-w-0 truncate text-ui-sm text-foreground-subtle @2xl/favorites:inline">
            {intl.formatMessage({ id: "favorites.page.subtitle" })}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <DropdownMenu>
            {/* 修复原因：手机 Web 侧栏展开时内容区只剩约 190px，带文字的「批量导出」把页头撑出容器，
                整页被横向裁切。容器 < 20rem 时只保留图标（tooltip 与 aria-label 提供名称）。 */}
            <ControlHintTooltip title={exportBundleLabel} side="bottom">
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  disabled={items.length === 0}
                  aria-label={exportBundleLabel}
                  data-testid="favorites-export-bundle"
                  className="@max-xs/favorites:w-8 @max-xs/favorites:px-0"
                >
                  <DownloadIcon data-icon="inline-start" aria-hidden="true" />
                  <span className="@max-xs/favorites:hidden">{exportBundleLabel}</span>
                  <ChevronDownIcon
                    data-icon="inline-end"
                    className="text-foreground-subtle @max-xs/favorites:hidden"
                    aria-hidden="true"
                  />
                </Button>
              </DropdownMenuTrigger>
            </ControlHintTooltip>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void handleExportBundle("md")}>
                <FileCode2Icon className="text-foreground-subtle" aria-hidden="true" />
                {intl.formatMessage({ id: "favorites.export.markdown" })}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleExportBundle("txt")}>
                <FileTextIcon className="text-foreground-subtle" aria-hidden="true" />
                {intl.formatMessage({ id: "favorites.export.plainText" })}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <FavoritesStorageMenu
            storageDir={storageDir}
            isCustomDir={isCustomDir}
            canOpenFolder={isDesktop && Boolean(storageDir)}
            onOpenFolder={() => void handleOpenStorageDir()}
            onCopyPath={() => void handleCopyStoragePath()}
            onChangeFolder={() => void handlePickCustomDir()}
            onResetFolder={() => void applyStorageDir(null)}
          />
        </div>
      </header>

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "favorites.page.loading" })}
        </div>
      ) : unavailable ? (
        <PageMessage
          title={intl.formatMessage({ id: "favorites.toast.unavailable" })}
          description={intl.formatMessage({ id: "favorites.page.unavailableDescription" })}
        />
      ) : showEmptyLibrary ? (
        <PageMessage
          title={intl.formatMessage({ id: "favorites.page.emptyTitle" })}
          description={intl.formatMessage({ id: "favorites.page.emptyDescription" })}
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <FavoritesListPane
            className={cn(mobileDetailOpen && selectedEntry && "@max-3xl/favorites:hidden")}
            items={items}
            allTags={allTags}
            query={query}
            onQueryChange={setQuery}
            pinnedOnly={pinnedOnly}
            onPinnedOnlyChange={setPinnedOnly}
            selectedTags={selectedTags}
            onToggleTag={toggleTagFilter}
            onClearTags={() => setSelectedTags([])}
            onClearFilters={clearFilters}
            selectedId={selectedEntry?.id ?? null}
            onSelect={handleSelect}
          />
          {selectedEntry ? (
            <FavoriteDetailPane
              key={selectedEntry.id}
              entry={selectedEntry}
              className={cn(!mobileDetailOpen && "@max-3xl/favorites:hidden")}
              showBack
              onBack={() => setMobileDetailOpen(false)}
              copied={copiedId === selectedEntry.id}
              saving={savingEdit}
              onUseInNewTask={onUseInNewTask}
              onCopy={() => void handleCopy(selectedEntry)}
              onExport={(format) => void handleExportSingle(selectedEntry, format)}
              onTogglePin={() => void handleTogglePin(selectedEntry)}
              onDelete={() => void handleRemove(selectedEntry)}
              onSaveEdit={(payload) => handleSaveEdit(selectedEntry, payload)}
            />
          ) : (
            <div className="hidden min-w-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center @3xl/favorites:flex">
              <MousePointerClickIcon
                className="size-5 text-foreground-subtlest"
                aria-hidden="true"
              />
              <p className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "favorites.detail.emptySelection" })}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Web 端自定义本地存储目录弹窗（桌面端走原生目录选择器） */}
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
            size="lg"
            className="font-mono compact-web:text-mobile-input-safe"
            value={dirInput}
            onChange={(event) => setDirInput(event.target.value)}
            placeholder={defaultStorageDir}
          />
          <DialogFooter className="flex flex-wrap items-center justify-between gap-2 sm:justify-between">
            <Button type="button" variant="ghost" onClick={() => void handleSaveDirDialog(null)}>
              {intl.formatMessage({ id: "favorites.action.resetFolder" })}
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => setDirDialogOpen(false)}>
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                type="button"
                onClick={() => void handleSaveDirDialog(dirInput.trim() || null)}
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

function PageMessage({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <BookmarkIcon className="size-6 text-foreground-subtlest" aria-hidden="true" />
      <div className="text-ui-base font-medium text-foreground">{title}</div>
      <p className="max-w-md text-ui-sm text-foreground-subtle">{description}</p>
    </div>
  );
}
