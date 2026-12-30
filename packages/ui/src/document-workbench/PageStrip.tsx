import type { ReactNode } from "react";
import { FileTextIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { AssistantDocument, AssistantTask } from "@mcode/shared";
import { TID_ASSISTANT_PAGE } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import type { PageDocument } from "./assistantPages.js";
import type { PageNotice } from "./pageNotice.js";
import type { WorkbenchMention } from "./workbenchMemory.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 任务里已经有网页这一篇了。 */
export function isPageInTask(task: AssistantTask | null, page: PageDocument): boolean {
  const current = page.ready?.document;
  if (!current) return false;
  return targetsOf(task).some(
    ({ url, libraryId }) =>
      url === current.url || (libraryId !== null && libraryId === current.libraryId),
  );
}

export function targetsOf(task: AssistantTask | null): AssistantDocument[] {
  return task?.documents.filter((document) => document.role === "target") ?? [];
}

/** 输入框上方的一行：这句话会用在哪几篇上，网页里的那一篇能不能处理。 */
export function PageStrip({
  page,
  notice,
  noticeClassName,
  task,
  usesPage,
  mentions,
  onUsePage,
  onRemoveMention,
}: {
  page: PageDocument;
  /** 网页里没有能问的文档时的原因和下一步，或者网页还停在登录页。 */
  notice: PageNotice | null;
  /** 开场已经写着的时候，这里不再说一遍。 */
  noticeClassName: string | undefined;
  /** 还没做完的任务；说的话会接在它后面。 */
  task: AssistantTask | null;
  /** 这句话会带上网页里的这一篇。 */
  usesPage: boolean;
  mentions: readonly WorkbenchMention[];
  onUsePage(use: boolean): void;
  onRemoveMention(libraryId: string): void;
}) {
  const { text, title, list } = useWorkbenchText();
  const targets = targetsOf(task);
  const current = page.ready?.document ?? null;
  const inTask = isPageInTask(task, page);
  const chosen = current && usesPage && !inTask ? current : null;
  // 任务做到一半，网页去了别处：说清楚任务没有变，要不要一起处理由用户点。
  const other = current && !usesPage && !inTask ? current : null;
  const hasFirstLine = targets.length > 0 || chosen !== null || mentions.length > 0;
  return (
    <div
      className="flex min-w-0 flex-col gap-1 text-ui-sm empty:hidden"
      data-testid={TID_ASSISTANT_PAGE}
      data-state={page.page?.state ?? page.status}
    >
      {hasFirstLine ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {targets.length > 0 || chosen ? (
            <span className="shrink-0 text-foreground-subtle">
              {text(targets.length > 0 ? "page.working" : "page.target")}
            </span>
          ) : null}
          {targets.length > 0 ? (
            <span className="min-w-0 truncate text-foreground">
              {list(targets.map((item) => title(item.title)))}
            </span>
          ) : null}
          {chosen ? (
            <Chip
              label={title(chosen.title)}
              removeLabel={text("page.leaveOut", { title: title(chosen.title) })}
              onRemove={() => onUsePage(false)}
            />
          ) : null}
          {mentions.length > 0 ? (
            <span className="shrink-0 text-foreground-subtle">{text("page.mentions")}</span>
          ) : null}
          {mentions.map((mention) => (
            <Chip
              key={mention.libraryId}
              label={title(mention.title)}
              removeLabel={text("page.leaveOut", { title: title(mention.title) })}
              onRemove={() => onRemoveMention(mention.libraryId)}
            />
          ))}
        </div>
      ) : null}
      {other ? (
        <Line
          action={
            <Button type="button" variant="outline" size="sm" onClick={() => onUsePage(true)}>
              {text("page.include")}
            </Button>
          }
        >
          {text(targets.length > 0 ? "page.other" : "page.leftOut", { title: title(other.title) })}
        </Line>
      ) : null}
      {page.ready?.canEdit === "no" && (chosen || inTask) ? (
        <Line warning>{text("page.readOnly")}</Line>
      ) : null}
      {notice && !notice.referenced && !(page.status === "none" && hasFirstLine) ? (
        <Line
          className={noticeClassName}
          icon={
            notice.tone === "loading" ? (
              <Spinner className="size-3" role={undefined} aria-hidden="true" />
            ) : undefined
          }
          warning={notice.tone === "warning"}
          action={notice.action}
        >
          {notice.message}
        </Line>
      ) : null}
    </div>
  );
}

function Line({
  icon,
  warning = false,
  action,
  className,
  children,
}: {
  icon?: ReactNode;
  warning?: boolean;
  className?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-start gap-1.5",
        warning ? "text-warning-surface-foreground" : "text-foreground-subtle",
        className,
      )}
    >
      <span className="mt-1 shrink-0" aria-hidden="true">
        {icon ??
          (warning ? (
            <TriangleAlertIcon className="size-3" />
          ) : (
            <FileTextIcon className="size-3" />
          ))}
      </span>
      <span className="min-w-40 flex-1 break-words">{children}</span>
      {action}
    </div>
  );
}

function Chip({
  label,
  removeLabel,
  onRemove,
}: {
  label: string;
  removeLabel: string;
  onRemove(): void;
}) {
  return (
    <span className="flex max-w-full min-w-0 items-center gap-1 rounded-md bg-tag py-0.5 pr-0.5 pl-1.5 text-foreground">
      <FileTextIcon className="size-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate" title={label}>
        {label}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={removeLabel}
        onClick={onRemove}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </span>
  );
}
