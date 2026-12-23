import { useMemo, useState } from "react";
import { NewspaperIcon, PlusIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { INBOX_BROADCAST_CHANNEL } from "@mcode/services";
import type { InboxDigest, InboxMessage } from "@mcode/shared";
import {
  TID_INBOX_DIGEST,
  TID_INBOX_DIGEST_CREATE,
  TID_INBOX_DIGEST_POINT,
  TID_INBOX_DIGEST_REMOVE,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import {
  PanelChip,
  PanelEmpty,
  PanelIconButton,
  PanelNotice,
  useServiceQuery,
} from "@/panel-kit/index.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { InboxTodos } from "./InboxBrief.js";
import { InboxDigestDialog } from "./InboxDigestDialog.js";
import { reportInboxFailure, useInboxErrorToast } from "./inboxErrors.js";
import { useInboxFormats } from "./inboxFormat.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { MessageBubble } from "./InboxMessages.js";
import { useInboxPage } from "./inboxContext.js";
import { InboxSectionPage } from "./InboxSectionPage.js";
import { useConversationTitle, useInboxText } from "./inboxText.js";
import { useInboxServices } from "./useInboxServices.js";

const DIGEST_LIMIT = 50;

/** 每天给关注的群写的摘要，和手动写的。每一条要点都能展开原消息。 */
export function InboxDigestsTab() {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { service, hasModel, remote, chooseModel, showTab, overview } = useInboxPage();
  const { broadcast } = useInboxServices();
  const [creating, setCreating] = useState(false);
  const load = useMemo(() => () => service.listDigests({ limit: DIGEST_LIMIT }), [service]);
  const list = useServiceQuery(load, {
    broadcast,
    channel: INBOX_BROADCAST_CHANNEL,
    active: true,
    report: (error) => reportInboxFailure("digests", error),
  });
  const create =
    hasModel && !remote ? (
      <Button
        type="button"
        variant="outline"
        size="lg"
        data-testid={TID_INBOX_DIGEST_CREATE}
        onClick={() => setCreating(true)}
      >
        <PlusIcon data-icon="inline-start" aria-hidden="true" />
        {text("digests.create")}
      </Button>
    ) : null;

  return (
    <InboxSectionPage description={text("digests.description")} action={create}>
      {list.data === null ? (
        list.issue ? (
          <PanelEmpty icon={TriangleAlertIcon} title={text("list.loadFailed")}>
            <p className="text-ui-sm text-foreground-subtle">
              <InboxIssueText issue={list.issue} />
            </p>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="mt-1"
              onClick={() => void list.refresh()}
            >
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          </PanelEmpty>
        ) : (
          <p className="py-10 text-center text-ui-sm text-foreground-subtle" role="status">
            {intl.formatMessage({ id: "common.loading" })}
          </p>
        )
      ) : list.data.length === 0 ? (
        <PanelEmpty
          icon={NewspaperIcon}
          title={text("digests.empty")}
          description={text(
            remote
              ? "digests.emptyRemote"
              : !hasModel
                ? "digests.emptyModel"
                : overview.settings.dailyDigest
                  ? "digests.emptyFollow"
                  : "digests.emptyOff",
          )}
        >
          {remote ? null : hasModel ? (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="mt-1"
              onClick={() => showTab(overview.settings.dailyDigest ? "conversations" : "settings")}
            >
              {text(overview.settings.dailyDigest ? "digests.pickGroups" : "digests.openSettings")}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="mt-1"
              onClick={chooseModel}
            >
              {text("list.chooseModel")}
            </Button>
          )}
        </PanelEmpty>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.data.map((digest) => (
            <li key={digest.id}>
              <DigestCard digest={digest} onChanged={list.refresh} />
            </li>
          ))}
        </ul>
      )}
      {creating ? (
        <InboxDigestDialog onClose={() => setCreating(false)} onCreated={list.refresh} />
      ) : null}
    </InboxSectionPage>
  );
}

function DigestCard({
  digest,
  onChanged,
}: {
  digest: InboxDigest;
  onChanged: () => Promise<void>;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const formats = useInboxFormats();
  const { service, remote, productName, overview } = useInboxPage();
  const showError = useInboxErrorToast();
  const requestConfirmation = useConfirmDialog();
  /** 展开了原消息的要点或待办。 */
  const [opened, setOpened] = useState<string | null>(null);
  const { conversation, sources } = digest;

  const remove = async () => {
    const confirmed = await requestConfirmation({
      title: text("digests.removeTitle"),
      description: text("digests.removeDescription"),
      confirmLabel: intl.formatMessage({ id: "common.delete" }),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      confirmVariant: "destructive",
    });
    if (!confirmed) return;
    try {
      await service.removeDigest({ digestId: digest.id });
      await onChanged();
    } catch (error) {
      showError("digest-remove", error);
    }
  };
  const product = productName(conversation.connectorId);
  const toggle = (key: string) => setOpened((current) => (current === key ? null : key));
  const originals = (ids: readonly string[]) =>
    (sources ?? []).filter((message) => ids.includes(message.id));

  return (
    <article
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3"
      data-testid={testId(TID_INBOX_DIGEST, digest.id)}
    >
      <header className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-ui-base font-semibold [overflow-wrap:anywhere] text-foreground">
            {titleOf(conversation)}
          </h3>
          <p className="text-ui-sm text-foreground-subtle">
            {[
              formats.range(digest.from, digest.to),
              overview.accounts.length > 1 ? product : null,
              digest.status === "ready"
                ? text("digests.messages", { count: formats.count(digest.messageCount) })
                : null,
            ]
              .filter((part) => part !== null)
              .join(" · ")}
          </p>
        </div>
        {remote ? null : (
          <PanelIconButton
            label={text("digests.remove")}
            icon={Trash2Icon}
            data-testid={TID_INBOX_DIGEST_REMOVE}
            onClick={() => void remove()}
          />
        )}
      </header>
      {digest.status === "writing" ? (
        <p className="text-ui-sm text-foreground-subtle" role="status">
          {text("digests.writing")}
        </p>
      ) : digest.status === "failed" ? (
        <PanelNotice tone="warning" role="status">
          {text("digests.failed")}
          <InboxIssueText issue={digest.issue ?? { code: "internal" }} />
        </PanelNotice>
      ) : (
        <>
          {digest.points.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {digest.points.map((point, index) => (
                <li key={index} className="flex flex-col gap-2">
                  <DigestPoint
                    text={point.text}
                    aboutMe={point.aboutMe}
                    open={opened === `point-${index}`}
                    onToggle={sources ? () => toggle(`point-${index}`) : null}
                  />
                  {opened === `point-${index}` ? (
                    <Originals messages={originals(point.messageIds)} product={product} />
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ui-base text-foreground-subtle">{text("digests.nothing")}</p>
          )}
          <InboxTodos
            todos={digest.todos}
            onShowMessage={sources ? (id) => toggle(`todo-${id}`) : null}
          >
            {(todo) =>
              todo.messageId && opened === `todo-${todo.messageId}` ? (
                <Originals messages={originals([todo.messageId])} product={product} />
              ) : null
            }
          </InboxTodos>
          {digest.incomplete ? (
            <p className="text-ui-sm text-foreground-subtle">{text("digests.incomplete")}</p>
          ) : null}
        </>
      )}
    </article>
  );
}

function DigestPoint({
  text: value,
  aboutMe,
  open,
  onToggle,
}: {
  text: string;
  aboutMe: boolean;
  open: boolean;
  onToggle: (() => void) | null;
}) {
  const text = useInboxText();
  return (
    <div className="flex items-start gap-2">
      <span
        className="mt-[0.55rem] size-1 shrink-0 rounded-full bg-foreground-subtle"
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 text-ui-base leading-6 [overflow-wrap:anywhere] text-foreground">
        {value}
        {aboutMe ? (
          <span className="ml-2 inline-flex align-middle">
            <PanelChip tone="progress">{text("digests.aboutMe")}</PanelChip>
          </span>
        ) : null}
      </span>
      {onToggle ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0 text-ui-sm text-foreground-subtle"
          aria-expanded={open}
          data-testid={TID_INBOX_DIGEST_POINT}
          onClick={onToggle}
        >
          {text(open ? "brief.hideSource" : "brief.source")}
        </Button>
      ) : null}
    </div>
  );
}

function Originals({ messages, product }: { messages: readonly InboxMessage[]; product: string }) {
  const text = useInboxText();
  return (
    <div className="ml-3 flex flex-col gap-2 rounded-xl border border-border bg-background p-3">
      {messages.length > 0 ? (
        messages.map((message) => (
          <MessageBubble key={message.id} message={message} product={product} />
        ))
      ) : (
        <p className="text-ui-sm text-foreground-subtle">{text("message.gone")}</p>
      )}
    </div>
  );
}
