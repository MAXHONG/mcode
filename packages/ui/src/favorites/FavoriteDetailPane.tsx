import { useState, type ReactNode } from "react";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FileCode2Icon,
  FileTextIcon,
  FolderIcon,
  MessageSquareIcon,
  PencilIcon,
  PinIcon,
  SendIcon,
  Trash2Icon,
} from "lucide-react";
import { normalizeFavoriteTags, type ExportFormat, type FavoriteEntry } from "@mcode/shared";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { MessageResponse } from "@/components/ai-elements/message.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { formatFavoriteDateTime } from "./favoritesFormat.js";

export interface FavoriteEditPayload {
  title: string;
  content: string;
  tags: string[];
  note: string;
}

/**
 * 详情栏：标题 + meta + 内联标签 → 操作栏 → 备注 → 正文。
 * 修复原因：置顶 / 编辑 / 删除原本是没有任何提示的纯图标按钮；标签被包在单独的带边框空框里，
 * 标题单行截断。这里所有图标按钮统一 ControlHintTooltip + aria-label，标签改为 meta 下的内联 chips。
 */
export function FavoriteDetailPane({
  entry,
  className,
  showBack,
  onBack,
  copied,
  saving,
  onUseInNewTask,
  onCopy,
  onExport,
  onTogglePin,
  onDelete,
  onSaveEdit,
}: {
  entry: FavoriteEntry;
  className?: string;
  showBack: boolean;
  onBack: () => void;
  copied: boolean;
  saving: boolean;
  onUseInNewTask?: (entry: FavoriteEntry) => void;
  onCopy: () => void;
  onExport: (format: ExportFormat) => void;
  onTogglePin: () => void;
  onDelete: () => void;
  /** 返回 true 表示保存成功，可以退出编辑态。 */
  onSaveEdit: (payload: FavoriteEditPayload) => Promise<boolean>;
}) {
  const { intl, locale } = useMcodeIntl();
  // 编辑态只属于当前条目：父组件以 entry.id 作为 key 渲染本组件，切换条目时编辑草稿自然丢弃。
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<FavoriteEditPayload & { tagsInput: string }>({
    title: "",
    content: "",
    tags: [],
    note: "",
    tagsInput: "",
  });

  const backLabel = intl.formatMessage({ id: "project.back" });
  const pinLabel = intl.formatMessage({
    id: entry.pinned ? "favorites.action.unpin" : "favorites.action.pin",
  });
  const editLabel = intl.formatMessage({ id: "favorites.action.edit" });
  const deleteLabel = intl.formatMessage({ id: "favorites.action.delete" });
  const updatedAtLabel = formatFavoriteDateTime(entry.updatedAt, locale);

  const startEdit = () => {
    setDraft({
      title: entry.title,
      content: entry.content,
      tags: entry.tags,
      note: entry.note ?? "",
      tagsInput: entry.tags.join(", "),
    });
    setEditing(true);
  };

  const submitEdit = async () => {
    const ok = await onSaveEdit({
      title: draft.title.trim(),
      content: draft.content,
      tags: normalizeFavoriteTags(draft.tagsInput.split(/[,，]/u)),
      note: draft.note.trim(),
    });
    if (ok) setEditing(false);
  };

  return (
    <section
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", className)}
      data-testid="favorites-detail"
      data-favorite-id={entry.id}
    >
      <header className="flex shrink-0 flex-col gap-3 border-b border-border px-4 py-4 @xl/favorites:px-6">
        <div className="flex min-w-0 items-start gap-2">
          {/* 返回按钮只在单栏（窄容器）详情中可见；宽容器双栏时由容器查询隐藏。 */}
          {showBack ? (
            <ControlHintTooltip title={backLabel}>
              <Button
                type="button"
                variant="ghost"
                size="icon-md"
                aria-label={backLabel}
                data-testid="favorites-detail-back"
                className="-ml-1.5 @3xl/favorites:hidden"
                onClick={onBack}
              >
                <ArrowLeftIcon className="size-4" aria-hidden="true" />
              </Button>
            </ControlHintTooltip>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <h2
              className="line-clamp-2 break-words text-ui-lg font-semibold text-foreground"
              title={entry.title}
            >
              {entry.title}
            </h2>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-foreground-subtlest">
              <span className="inline-flex min-w-0 items-center gap-1">
                <FolderIcon className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {entry.source?.projectName ??
                    intl.formatMessage({ id: "favorites.source.local" })}
                </span>
              </span>
              {entry.source?.sessionTitle ? (
                <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                  <MessageSquareIcon className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate" title={entry.source.sessionTitle}>
                    {entry.source.sessionTitle}
                  </span>
                </span>
              ) : null}
              <span className="shrink-0">
                {intl.formatMessage({ id: "favorites.detail.updatedAt" }, { time: updatedAtLabel })}
              </span>
            </div>
            {entry.tags.length > 0 ? (
              <ul
                className="flex flex-wrap gap-1"
                aria-label={intl.formatMessage({ id: "favorites.field.tags" })}
              >
                {entry.tags.map((tag) => (
                  <li
                    key={tag}
                    className="rounded-md bg-tag px-1.5 text-ui-xs leading-5 text-foreground-subtle"
                  >
                    #{tag}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>

        {!editing ? (
          <div className="flex flex-wrap items-center gap-2">
            {onUseInNewTask ? (
              <Button
                type="button"
                variant="default"
                size="lg"
                data-testid="favorites-action-use"
                onClick={() => onUseInNewTask(entry)}
              >
                <SendIcon aria-hidden="true" />
                {intl.formatMessage({ id: "favorites.action.useInNewTask" })}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="lg"
              data-testid="favorites-action-copy"
              onClick={onCopy}
            >
              {copied ? (
                <CheckIcon className="text-success" aria-hidden="true" />
              ) : (
                <CopyIcon aria-hidden="true" />
              )}
              {intl.formatMessage({
                id: copied ? "favorites.action.copied" : "favorites.action.copy",
              })}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  data-testid="favorites-action-export"
                >
                  {intl.formatMessage({ id: "favorites.action.export" })}
                  <ChevronDownIcon
                    data-icon="inline-end"
                    className="text-foreground-subtle"
                    aria-hidden="true"
                  />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => onExport("md")}>
                  <FileCode2Icon className="text-foreground-subtle" aria-hidden="true" />
                  {intl.formatMessage({ id: "favorites.export.markdown" })}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onExport("txt")}>
                  <FileTextIcon className="text-foreground-subtle" aria-hidden="true" />
                  {intl.formatMessage({ id: "favorites.export.plainText" })}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <div className="ml-auto flex items-center gap-0.5">
              <ControlHintTooltip title={pinLabel}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-md"
                  aria-label={pinLabel}
                  aria-pressed={entry.pinned}
                  data-testid="favorites-action-pin"
                  className={cn(
                    entry.pinned ? "text-primary hover:text-primary" : "text-foreground-subtle",
                  )}
                  onClick={onTogglePin}
                >
                  <PinIcon
                    className={cn("size-4", entry.pinned && "fill-current")}
                    aria-hidden="true"
                  />
                </Button>
              </ControlHintTooltip>
              <ControlHintTooltip title={editLabel}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-md"
                  aria-label={editLabel}
                  data-testid="favorites-action-edit"
                  className="text-foreground-subtle"
                  onClick={startEdit}
                >
                  <PencilIcon className="size-4" aria-hidden="true" />
                </Button>
              </ControlHintTooltip>
              <ControlHintTooltip title={deleteLabel}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-md"
                  aria-label={deleteLabel}
                  data-testid="favorites-action-delete"
                  className="text-foreground-subtle hover:text-destructive"
                  onClick={onDelete}
                >
                  <Trash2Icon className="size-4" aria-hidden="true" />
                </Button>
              </ControlHintTooltip>
            </div>
          </div>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 py-5 @xl/favorites:px-6">
          {editing ? (
            <form
              className="flex flex-col gap-4"
              data-testid="favorites-edit-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submitEdit();
              }}
            >
              <EditField label={intl.formatMessage({ id: "favorites.field.title" })}>
                <Input
                  size="lg"
                  value={draft.title}
                  maxLength={120}
                  placeholder={intl.formatMessage({ id: "favorites.field.titlePlaceholder" })}
                  onChange={(event) => setDraft((prev) => ({ ...prev, title: event.target.value }))}
                />
              </EditField>
              <EditField
                label={intl.formatMessage({ id: "favorites.field.tags" })}
                hint={intl.formatMessage({ id: "favorites.field.tagsCommaHint" })}
              >
                <Input
                  size="lg"
                  value={draft.tagsInput}
                  placeholder={intl.formatMessage({ id: "favorites.field.tagsCommaPlaceholder" })}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, tagsInput: event.target.value }))
                  }
                />
              </EditField>
              <EditField label={intl.formatMessage({ id: "favorites.field.note" })}>
                <Input
                  size="lg"
                  value={draft.note}
                  placeholder={intl.formatMessage({ id: "favorites.field.notePlaceholder" })}
                  onChange={(event) => setDraft((prev) => ({ ...prev, note: event.target.value }))}
                />
              </EditField>
              <EditField label={intl.formatMessage({ id: "favorites.field.content" })}>
                <Textarea
                  value={draft.content}
                  rows={14}
                  className="min-h-64 rounded-lg border-input-border bg-input font-mono text-ui-sm hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused focus-visible:ring-0"
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, content: event.target.value }))
                  }
                />
              </EditField>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  disabled={saving}
                  onClick={() => setEditing(false)}
                >
                  {intl.formatMessage({ id: "common.cancel" })}
                </Button>
                <Button type="submit" size="lg" disabled={saving} data-testid="favorites-edit-save">
                  {intl.formatMessage({ id: "favorites.action.save" })}
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col gap-5">
              {entry.note?.trim() ? (
                <div className="flex flex-col gap-1 border-l-2 border-border pl-3">
                  <span className="text-ui-xs font-medium text-foreground-subtlest">
                    {intl.formatMessage({ id: "favorites.detail.note" })}
                  </span>
                  <p className="whitespace-pre-wrap break-words text-ui-sm text-foreground-subtle">
                    {entry.note}
                  </p>
                </div>
              ) : null}
              <div className="min-w-0 text-ui-base">
                <MessageResponse>{entry.content}</MessageResponse>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function EditField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-ui-sm font-medium text-foreground">{label}</span>
      {children}
      {hint ? <span className="text-ui-xs text-foreground-subtlest">{hint}</span> : null}
    </label>
  );
}
