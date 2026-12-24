import type { ReactNode } from "react";
import { FileTextIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { AssistantDocument, AssistantPage, AssistantTask } from "@mcode/shared";
import { TID_ASSISTANT_PAGE } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import {
  useConnectorAccountName,
  useConnectorsSummary,
  type ConnectorSignInRequest,
} from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { PageDocument } from "./assistantPages.js";
import type { WorkbenchMention } from "./workbenchMemory.js";
import { IssueNote } from "./IssueNote.js";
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
  opening,
  task,
  usesPage,
  mentions,
  onUsePage,
  onRemoveMention,
  onSignIn,
}: {
  page: PageDocument;
  /** 旁边开着网页，但还没有打开好，或停在登录页。 */
  opening: boolean;
  /** 还没做完的任务；说的话会接在它后面。 */
  task: AssistantTask | null;
  /** 这句话会带上网页里的这一篇。 */
  usesPage: boolean;
  mentions: readonly WorkbenchMention[];
  onUsePage(use: boolean): void;
  onRemoveMention(libraryId: string): void;
  onSignIn(request: ConnectorSignInRequest): void;
}) {
  const { intl } = useMcodeIntl();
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
      {page.status === "none" && !hasFirstLine ? (
        <Line>{text(opening ? "page.opening" : "page.none")}</Line>
      ) : null}
      {page.status === "loading" ? (
        <Line icon={<Spinner className="size-3" role={undefined} aria-hidden="true" />}>
          {text("page.recognizing")}
        </Line>
      ) : null}
      {page.status === "failed" ? (
        <Line
          warning
          action={
            <Button type="button" variant="outline" size="sm" onClick={() => void page.refresh()}>
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          }
        >
          {text("page.failed")}
        </Line>
      ) : null}
      {page.page && page.page.state !== "ready" ? (
        <UnreadyPage page={page.page} document={page} onSignIn={onSignIn} />
      ) : null}
    </div>
  );
}

function UnreadyPage({
  page,
  document,
  onSignIn,
}: {
  page: Exclude<AssistantPage, { state: "ready" }>;
  document: PageDocument;
  onSignIn(request: ConnectorSignInRequest): void;
}) {
  const { text } = useWorkbenchText();
  const accountName = useConnectorAccountName();
  const { nameOf } = useConnectorsSummary();
  if (page.state === "choose-account") {
    return (
      <div className="flex min-w-0 flex-col gap-1.5" role="group" aria-label={text("page.choose")}>
        <Line>{text("page.choose")}</Line>
        <div className="flex min-w-0 flex-wrap gap-1.5">
          {page.accountIds.map((accountId) => (
            <Button
              key={accountId}
              type="button"
              variant="outline"
              className="max-w-full"
              disabled={document.choosing}
              onClick={() => void document.chooseAccount(accountId)}
            >
              <span className="truncate">
                {accountName(accountId)?.full ?? text("page.unknownAccount")}
              </span>
            </Button>
          ))}
        </div>
      </div>
    );
  }
  const { connector, issue } = page;
  const signIn =
    connector !== null && (page.reason === "not-connected" || issue?.code === "signed-out")
      ? () => onSignIn({ connectorId: connector, accountId: null, grants: null })
      : null;
  return (
    <Line
      warning={page.reason !== "not-a-document"}
      action={
        signIn ? (
          <Button type="button" variant="outline" size="sm" onClick={signIn}>
            {text("signIn.action")}
          </Button>
        ) : null
      }
    >
      {page.reason === "failed" && issue ? (
        <IssueNote issue={issue} />
      ) : (
        text(`page.reason.${page.reason}`, { product: connector ? nameOf(connector) : "" })
      )}
    </Line>
  );
}

function Line({
  icon,
  warning = false,
  action,
  children,
}: {
  icon?: ReactNode;
  warning?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={
        warning
          ? "flex min-w-0 items-start gap-1.5 text-warning-surface-foreground"
          : "flex min-w-0 items-start gap-1.5 text-foreground-subtle"
      }
    >
      <span className="mt-1 shrink-0" aria-hidden="true">
        {icon ??
          (warning ? (
            <TriangleAlertIcon className="size-3" />
          ) : (
            <FileTextIcon className="size-3" />
          ))}
      </span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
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
