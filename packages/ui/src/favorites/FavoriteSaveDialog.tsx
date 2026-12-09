import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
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
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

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

  useEffect(() => {
    if (!open) return;
    if (existingEntry) {
      setTitle(existingEntry.title);
      setTags(existingEntry.tags);
      setNote(existingEntry.note ?? "");
      setPinned(existingEntry.pinned);
    } else {
      setTitle(suggestFavoriteTitle(initialContent, source?.sessionTitle));
      setTags(source?.projectName ? normalizeFavoriteTags([source.projectName]) : []);
      setNote("");
      setPinned(false);
    }
    setTagInput("");
    setSaving(false);
  }, [existingEntry, initialContent, open, source]);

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
        title: title.trim() || suggestFavoriteTitle(initialContent, source?.sessionTitle),
        content: existingEntry ? existingEntry.content : initialContent,
        tags: finalTags,
        note: note.trim() || undefined,
        pinned,
        source: existingEntry?.source ?? source,
      });
      onOpenChange(false);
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
    } finally {
      setSaving(false);
    }
  };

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
                    aria-label={`Remove ${tag}`}
                    className="rounded hover:text-destructive"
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
                className="min-w-[120px] flex-1 bg-transparent text-ui-sm text-foreground outline-none placeholder:text-foreground-subtlest"
              />
              {tagInput.trim() ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-ui-xs"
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
