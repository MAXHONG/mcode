import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { BookmarkIcon, PinIcon, PlusIcon, TagIcon, Trash2Icon, XIcon } from "lucide-react";
import {
  normalizeFavoriteTags,
  suggestFavoriteTitle,
  type FavoriteEntry,
  type FavoriteSourceRef,
  type FavoriteTagStat,
} from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { errorMessageOf, isFavoritesChannelUnavailableError } from "./favoritesFormat.js";

export interface FavoriteSaveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingEntry?: FavoriteEntry | null;
  initialContent: string;
  source?: FavoriteSourceRef;
  availableTags?: readonly FavoriteTagStat[];
  onSave: (payload: {
    id?: string;
    title: string;
    content: string;
    tags: string[];
    note?: string;
    pinned: boolean;
    source?: FavoriteSourceRef;
  }) => Promise<void>;
  onRemove?: (id: string) => Promise<void>;
}

export function FavoriteSaveDialog({
  open,
  onOpenChange,
  existingEntry,
  initialContent,
  source,
  availableTags = [],
  onSave,
  onRemove,
}: FavoriteSaveDialogProps) {
  const { intl } = useMcodeIntl();
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [note, setNote] = useState("");
  const [pinned, setPinned] = useState(false);
  const [saving, setSaving] = useState(false);

  const untitledLabel = intl.formatMessage({ id: "favorites.exportLabel.untitled" });
  // Bug 原因：初始化 effect 依赖 source / initialContent，父组件每次渲染都会传入新的 source 对象，
  // 弹窗打开期间任何重渲染都会把用户正在编辑的标题、标签、备注重置。
  // 修复：只在「打开」或「目标条目（id）变化」时初始化一次；最新的 props 通过 ref 读取。
  const initInputsRef = useRef({ existingEntry, initialContent, source, untitledLabel });
  initInputsRef.current = { existingEntry, initialContent, source, untitledLabel };
  const existingEntryId = existingEntry?.id ?? null;
  useEffect(() => {
    if (!open) return;
    const inputs = initInputsRef.current;
    if (inputs.existingEntry) {
      setTitle(inputs.existingEntry.title);
      setTags(inputs.existingEntry.tags);
      setNote(inputs.existingEntry.note ?? "");
      setPinned(inputs.existingEntry.pinned);
    } else {
      setTitle(
        suggestFavoriteTitle(
          inputs.initialContent,
          inputs.source?.sessionTitle,
          inputs.untitledLabel,
        ),
      );
      setTags(inputs.source?.projectName ? normalizeFavoriteTags([inputs.source.projectName]) : []);
      setNote("");
      setPinned(false);
    }
    setTagInput("");
    setSaving(false);
  }, [existingEntryId, open]);

  const suggestedTags = useMemo(() => {
    const selectedSet = new Set(tags.map((t) => t.toLowerCase()));
    const candidates: string[] = [];
    if (source?.projectName && !selectedSet.has(source.projectName.toLowerCase())) {
      candidates.push(source.projectName);
    }
    for (const item of availableTags) {
      if (!selectedSet.has(item.tag.toLowerCase()) && !candidates.includes(item.tag)) {
        candidates.push(item.tag);
      }
      if (candidates.length >= 10) break;
    }
    return candidates;
  }, [availableTags, source?.projectName, tags]);

  const addTagValue = (raw: string) => {
    const parts = raw
      .split(/[,，]/u)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    setTags((prev) => normalizeFavoriteTags([...prev, ...parts]));
    setTagInput("");
  };

  const handleTagKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addTagValue(tagInput);
    } else if (event.key === "Backspace" && !tagInput && tags.length > 0) {
      setTags((prev) => prev.slice(0, -1));
    }
  };

  const handleSubmit = async () => {
    if (saving) return;
    const finalTags = tagInput.trim()
      ? normalizeFavoriteTags([...tags, ...tagInput.split(/[,，]/u)])
      : tags;
    setSaving(true);
    try {
      await onSave({
        ...(existingEntry ? { id: existingEntry.id } : {}),
        title:
          title.trim() || suggestFavoriteTitle(initialContent, source?.sessionTitle, untitledLabel),
        content: existingEntry ? existingEntry.content : initialContent,
        tags: finalTags,
        note: note.trim() || undefined,
        pinned,
        source: existingEntry?.source ?? source,
      });
      onOpenChange(false);
    } catch (error) {
      // Bug 原因：此前只有 try/finally，手机远控等环境下服务报错会变成未处理的 Promise 拒绝，
      // 用户点「保存」毫无反馈。这里统一提示，弹窗保持打开以便重试或取消。
      reportFavoriteActionError(error, "favorites.toast.saveFailed");
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!existingEntry || !onRemove || saving) return;
    setSaving(true);
    try {
      await onRemove(existingEntry.id);
      onOpenChange(false);
    } catch (error) {
      reportFavoriteActionError(error, "favorites.toast.removeFailed");
    } finally {
      setSaving(false);
    }
  };

  function reportFavoriteActionError(error: unknown, fallbackId: string) {
    logger.warn("[favorites] 收藏操作失败", { error: errorMessageOf(error) });
    const messageId = isFavoritesChannelUnavailableError(error)
      ? "favorites.toast.unavailable"
      : fallbackId;
    toast(intl.formatMessage({ id: messageId }), { variant: "warning" });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookmarkIcon className="size-4 text-primary" />
            {intl.formatMessage({
              id: existingEntry ? "favorites.dialog.editTitle" : "favorites.dialog.saveTitle",
            })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({ id: "favorites.dialog.description" })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3.5 py-1">
          <label className="flex flex-col gap-1.5">
            <span className="text-ui-xs font-medium text-foreground-subtle">
              {intl.formatMessage({ id: "favorites.field.title" })}
            </span>
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={intl.formatMessage({ id: "favorites.field.titlePlaceholder" })}
              maxLength={120}
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="text-ui-xs font-medium text-foreground-subtle">
              {intl.formatMessage({ id: "favorites.field.tags" })}
            </span>
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-input-border bg-input px-2.5 py-1.5">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-ui-xs text-foreground"
                >
                  <TagIcon className="size-3 text-foreground-subtle" />
                  {tag}
                  <button
                    type="button"
                    aria-label={intl.formatMessage({ id: "favorites.field.removeTag" }, { tag })}
                    className="rounded-sm hover:text-destructive"
                    onClick={() => setTags((prev) => prev.filter((item) => item !== tag))}
                  >
                    <XIcon className="size-3" />
                  </button>
                </span>
              ))}
              <input
                type="text"
                value={tagInput}
                onChange={(event) => setTagInput(event.target.value)}
                onKeyDown={handleTagKeyDown}
                onBlur={() => {
                  if (tagInput.trim()) addTagValue(tagInput);
                }}
                placeholder={intl.formatMessage({ id: "favorites.field.tagsPlaceholder" })}
                className="min-w-32 flex-1 bg-transparent text-ui-sm text-foreground outline-none placeholder:text-foreground-subtlest"
              />
              {tagInput.trim() ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={intl.formatMessage({ id: "favorites.field.addTag" })}
                  onClick={() => addTagValue(tagInput)}
                >
                  <PlusIcon className="size-3" />
                </Button>
              ) : null}
            </div>
            {suggestedTags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-ui-xs text-foreground-subtlest">
                  {intl.formatMessage({ id: "favorites.field.suggestedTags" })}
                </span>
                {suggestedTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="rounded-md border border-border bg-surface px-2 py-0.5 text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
                    onClick={() => addTagValue(tag)}
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-ui-xs font-medium text-foreground-subtle">
              {intl.formatMessage({ id: "favorites.field.note" })}
            </span>
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={intl.formatMessage({ id: "favorites.field.notePlaceholder" })}
              rows={2}
              className="resize-none"
            />
          </label>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => setPinned((prev) => !prev)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-ui-xs transition-colors",
                pinned
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border bg-surface text-foreground-subtle hover:bg-hover hover:text-foreground",
              )}
            >
              <PinIcon className="size-3.5" />
              {intl.formatMessage({ id: "favorites.action.pin" })}
            </button>
            {source?.projectName ? (
              <span className="truncate text-ui-xs text-foreground-subtlest">
                {intl.formatMessage(
                  { id: "favorites.source.fromProject" },
                  { project: source.projectName },
                )}
              </span>
            ) : null}
          </div>
        </div>

        <DialogFooter className="flex items-center justify-between gap-2 sm:justify-between">
          <div>
            {existingEntry && onRemove ? (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={saving}
                onClick={() => void handleRemove()}
              >
                <Trash2Icon className="mr-1.5 size-3.5" />
                {intl.formatMessage({ id: "favorites.action.unfavorite" })}
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
            <Button type="button" disabled={saving} onClick={() => void handleSubmit()}>
              {intl.formatMessage({ id: "favorites.action.save" })}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
