import { memo, useCallback, useState } from "react";
import { BookmarkIcon, DownloadIcon, FileCode2Icon, FileTextIcon } from "lucide-react";
import {
  formatSingleAnswerExport,
  type ExportFormat,
  type FavoriteEntry,
  type FavoriteSourceRef,
  type FavoriteTagStat,
} from "@mcode/shared";
import { MessageAction } from "@/components/ai-elements/message.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { logger } from "@/logger.js";
import type { MessageFavoriteAndExportActionsProps } from "./contract.js";
import { exportTextToFile } from "./exportFile.js";
import { FavoriteSaveDialog } from "./FavoriteSaveDialog.js";
import {
  buildFavoriteExportLabels,
  errorMessageOf,
  exportMimeType,
  isFavoritesChannelUnavailableError,
} from "./favoritesFormat.js";
import {
  buildFavoriteMessageKey,
  useFavoriteIndexStore,
  useFavoriteMessageEntry,
  useFavoritesService,
} from "./useFavoriteIndex.js";

export const MessageFavoriteAndExportActions = memo(function MessageFavoriteAndExportActions({
  text,
  rowId,
  source,
  favoriteEnabled = true,
}: MessageFavoriteAndExportActionsProps) {
  const { intl } = useMcodeIntl();
  const platform = useOptionalPlatform();
  const favoritesService = useFavoritesService();
  const indexStore = useFavoriteIndexStore();

  const messageId = source?.messageId?.trim() ?? "";
  const messageKey = messageId ? buildFavoriteMessageKey(source?.sessionId, messageId) : null;
  // 手机远控 Host 不暴露收藏频道：由调用方按 compactForRemoteControl 关闭，不发起任何收藏请求。
  const favoriteActive = favoriteEnabled && Boolean(favoritesService && indexStore && messageKey);
  const { entry: savedEntry, status: indexStatus } = useFavoriteMessageEntry(
    indexStore,
    messageKey,
    favoriteActive,
  );

  const [dialogOpen, setDialogOpen] = useState(false);
  // 打开弹窗时冻结一份目标条目与标签候选；弹窗打开期间索引刷新不会改写正在编辑的表单。
  const [dialogEntry, setDialogEntry] = useState<FavoriteEntry | null>(null);
  const [availableTags, setAvailableTags] = useState<readonly FavoriteTagStat[]>([]);

  const handleOpenFavoriteDialog = useCallback(async () => {
    if (!favoritesService || !indexStore || !messageKey) {
      toast(intl.formatMessage({ id: "favorites.toast.unavailable" }), { variant: "warning" });
      return;
    }
    // 先刷新索引，拿到其它入口（收藏夹页、其它窗口）刚做的修改；refresh 永不 reject。
    await indexStore.refresh();
    if (indexStore.getStatus() === "unavailable") {
      toast(intl.formatMessage({ id: "favorites.toast.unavailable" }), { variant: "warning" });
      return;
    }
    setDialogEntry(indexStore.getEntry(messageKey));
    setAvailableTags(indexStore.getAllTags());
    setDialogOpen(true);
  }, [favoritesService, indexStore, intl, messageKey]);

  const handleSaveFavorite = useCallback(
    async (payload: {
      id?: string;
      title: string;
      content: string;
      tags: string[];
      note?: string;
      pinned: boolean;
      source?: FavoriteSourceRef;
    }) => {
      if (!favoritesService) throw new Error("favorites_unavailable");
      try {
        if (payload.id) {
          await favoritesService.update({
            id: payload.id,
            title: payload.title,
            content: payload.content,
            tags: payload.tags,
            note: payload.note,
            pinned: payload.pinned,
          });
        } else {
          await favoritesService.save({
            title: payload.title,
            content: payload.content,
            tags: payload.tags,
            note: payload.note,
            pinned: payload.pinned,
            source: payload.source,
          });
        }
      } catch (error) {
        if (isFavoritesChannelUnavailableError(error)) indexStore?.markUnavailable();
        throw error;
      }
      indexStore?.invalidate();
      toast(intl.formatMessage({ id: "favorites.toast.saved" }), { variant: "success" });
    },
    [favoritesService, indexStore, intl],
  );

  const handleRemoveFavorite = useCallback(
    async (id: string) => {
      if (!favoritesService) throw new Error("favorites_unavailable");
      const res = await favoritesService.remove(id);
      if (!res.removed) return;
      indexStore?.invalidate();
      toast(intl.formatMessage({ id: "favorites.toast.removed" }), {
        // 默认提示只显示文本，取消收藏后也要像收藏夹详情一样显示「撤销」按钮。
        variant: "info",
        durationMs: 5000,
        actionLabel: intl.formatMessage({ id: "favorites.action.undo" }),
        onAction: () => {
          void favoritesService
            .restore(id)
            .then((restored) => {
              if (!restored) return;
              indexStore?.invalidate();
              toast(intl.formatMessage({ id: "favorites.toast.restored" }), {
                variant: "success",
              });
            })
            .catch((error: unknown) => {
              logger.warn("[favorites] 撤销删除失败", { error: errorMessageOf(error) });
              toast(intl.formatMessage({ id: "favorites.toast.restoreFailed" }), {
                variant: "warning",
              });
            });
        },
      });
    },
    [favoritesService, indexStore, intl],
  );

  const handleExport = useCallback(
    async (format: ExportFormat) => {
      const formatted = formatSingleAnswerExport({
        content: text,
        format,
        source,
        labels: buildFavoriteExportLabels(intl),
      });
      const result = await exportTextToFile(platform, {
        filename: formatted.filename,
        text: formatted.text,
        mimeType: exportMimeType(format),
      });
      if (result.cancelled) return;
      if (result.ok) {
        toast(
          intl.formatMessage({ id: "favorites.toast.exported" }, { filename: formatted.filename }),
          { variant: "success" },
        );
      } else {
        toast(intl.formatMessage({ id: "favorites.toast.exportFailed" }), { variant: "warning" });
      }
    },
    [intl, platform, source, text],
  );

  const showFavoriteButton = favoriteActive && indexStatus !== "unavailable";
  const favoriteLabel = intl.formatMessage({
    id: savedEntry ? "favorites.action.saved" : "favorites.action.favorite",
  });
  const exportLabel = intl.formatMessage({ id: "favorites.action.export" });

  return (
    <>
      {showFavoriteButton ? (
        <MessageAction
          aria-label={favoriteLabel}
          aria-pressed={Boolean(savedEntry)}
          label={favoriteLabel}
          tooltip={favoriteLabel}
          data-testid={`v4-favorite-${rowId}`}
          data-favorited={savedEntry ? "true" : "false"}
          className={cn(savedEntry && "!bg-primary/10 text-primary")}
          onClick={() => void handleOpenFavoriteDialog()}
        >
          <BookmarkIcon className={cn("size-3.5", savedEntry && "fill-current")} />
        </MessageAction>
      ) : null}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <MessageAction
            aria-label={exportLabel}
            label={exportLabel}
            tooltip={exportLabel}
            data-testid={`v4-export-${rowId}`}
          >
            <DownloadIcon className="size-3.5" />
          </MessageAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          <DropdownMenuItem onSelect={() => void handleExport("md")}>
            <FileCode2Icon className="size-3.5 text-foreground-subtle" />
            {intl.formatMessage({ id: "favorites.export.markdown" })}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleExport("txt")}>
            <FileTextIcon className="size-3.5 text-foreground-subtle" />
            {intl.formatMessage({ id: "favorites.export.plainText" })}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {dialogOpen ? (
        <FavoriteSaveDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          existingEntry={dialogEntry}
          initialContent={text}
          source={source}
          availableTags={availableTags}
          onSave={handleSaveFavorite}
          onRemove={handleRemoveFavorite}
        />
      ) : null}
    </>
  );
});
