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
import { useOptionalServices } from "@/hooks/useServices.js";
import type { MessageFavoriteAndExportActionsProps } from "./contract.js";
import { exportTextToFile } from "./exportFile.js";
import { FavoriteSaveDialog } from "./FavoriteSaveDialog.js";

export const MessageFavoriteAndExportActions = memo(function MessageFavoriteAndExportActions({
  text,
  rowId,
  source,
}: MessageFavoriteAndExportActionsProps) {
  const { intl } = useMcodeIntl();
  const platform = useOptionalPlatform();
  const favoritesService = useOptionalServices()?.favoritesService;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [savedEntry, setSavedEntry] = useState<FavoriteEntry | null>(null);
  const [availableTags, setAvailableTags] = useState<FavoriteTagStat[]>([]);

  const handleOpenFavoriteDialog = useCallback(async () => {
    if (!favoritesService) {
      toast(intl.formatMessage({ id: "favorites.toast.unavailable" }), { variant: "warning" });
      return;
    }
    try {
      const result = await favoritesService.list();
      setAvailableTags(result.allTags);
      const match = source?.messageId
        ? result.items.find((item) => item.source?.messageId === source.messageId) ?? null
        : savedEntry;
      setSavedEntry(match);
    } catch {
      // 列表读取失败仍允许打开保存弹窗
    }
    setDialogOpen(true);
  }, [favoritesService, intl, savedEntry, source?.messageId]);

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
      if (!favoritesService) return;
      const saved = payload.id
        ? await favoritesService.update({
            id: payload.id,
            title: payload.title,
            content: payload.content,
            tags: payload.tags,
            note: payload.note,
            pinned: payload.pinned,
          })
        : await favoritesService.save({
            title: payload.title,
            content: payload.content,
            tags: payload.tags,
            note: payload.note,
            pinned: payload.pinned,
            source: payload.source,
          });
      setSavedEntry(saved);
      toast(intl.formatMessage({ id: "favorites.toast.saved" }), { variant: "success" });
    },
    [favoritesService, intl],
  );

  const handleRemoveFavorite = useCallback(
    async (id: string) => {
      if (!favoritesService) return;
      const res = await favoritesService.remove(id);
      if (res.removed) {
        setSavedEntry(null);
        toast(intl.formatMessage({ id: "favorites.toast.removed" }), {
          durationMs: 5000,
          actionLabel: intl.formatMessage({ id: "favorites.action.undo" }),
          onAction: () => {
            void favoritesService.restore(id).then((restored) => {
              if (restored) {
                setSavedEntry(restored);
                toast(intl.formatMessage({ id: "favorites.toast.restored" }), {
                  variant: "success",
                });
              }
            });
          },
        });
      }
    },
    [favoritesService, intl],
  );

  const handleExport = useCallback(
    async (format: ExportFormat) => {
      const formatted = formatSingleAnswerExport({
        content: text,
        format,
        source,
      });
      const result = await exportTextToFile(platform, {
        filename: formatted.filename,
        text: formatted.text,
        mimeType: format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8",
      });
      if (result.cancelled) return;
      if (result.ok) {
        toast(
          intl.formatMessage(
            { id: "favorites.toast.exported" },
            { filename: formatted.filename },
          ),
          { variant: "success" },
        );
      } else {
        toast(intl.formatMessage({ id: "favorites.toast.exportFailed" }), { variant: "warning" });
      }
    },
    [intl, platform, source, text],
  );

  const favoriteLabel = intl.formatMessage({
    id: savedEntry ? "favorites.action.saved" : "favorites.action.favorite",
  });
  const exportLabel = intl.formatMessage({ id: "favorites.action.export" });

  return (
    <>
      {favoritesService ? (
        <MessageAction
          aria-label={favoriteLabel}
          aria-pressed={Boolean(savedEntry)}
          label={favoriteLabel}
          tooltip={favoriteLabel}
          data-testid={`v4-favorite-${rowId}`}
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
        <DropdownMenuContent align="start" className="min-w-[180px]">
          <DropdownMenuItem onSelect={() => void handleExport("md")}>
            <FileCode2Icon className="mr-2 size-3.5 text-foreground-subtle" />
            {intl.formatMessage({ id: "favorites.export.markdown" })}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleExport("txt")}>
            <FileTextIcon className="mr-2 size-3.5 text-foreground-subtle" />
            {intl.formatMessage({ id: "favorites.export.plainText" })}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {dialogOpen ? (
        <FavoriteSaveDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          existingEntry={savedEntry}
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
