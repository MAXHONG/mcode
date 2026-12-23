import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import type { InboxItem, InboxMessage } from "@mcode/shared";
import { TID_INBOX_DETAIL, TID_INBOX_EARLIER, TID_INBOX_THREAD } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty, PanelNotice } from "@/panel-kit/index.js";
import { InboxBrief } from "./InboxBrief.js";
import { InboxComposer } from "./InboxComposer.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { InboxItemHeader } from "./InboxItemHeader.js";
import { InboxMessages, useSplitMessages } from "./InboxMessages.js";
import { useInboxPage } from "./inboxContext.js";
import { useInboxText } from "./inboxText.js";
import { useInboxItem } from "./useInboxItem.js";

const HIGHLIGHT_MS = 2_000;

/** 一件事：摘要和待办、对话、回复。调用方按事项 id 设 key。 */
export function InboxItemDetail({
  itemId,
  active,
  onClose,
  onFinished,
}: {
  itemId: string;
  active: boolean;
  /** 窄屏返回列表。 */
  onClose: () => void;
  onFinished: (itemId: string) => void;
}) {
  const { intl } = useMcodeIntl();
  const { service } = useInboxPage();
  const query = useInboxItem(service, itemId, active);
  const { data: item, issue } = query;

  if (!item) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-testid={TID_INBOX_DETAIL}>
        {issue ? (
          <PanelEmpty
            icon={TriangleAlertIcon}
            title={intl.formatMessage({ id: "inbox.detail.loadFailed" })}
          >
            <p className="text-ui-sm text-foreground-subtle">
              <InboxIssueText issue={issue} />
            </p>
            <div className="mt-1 flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="@3xl/inbox:hidden"
                onClick={onClose}
              >
                {intl.formatMessage({ id: "inbox.detail.back" })}
              </Button>
              {issue.code === "not-found" ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => void query.refresh()}
                >
                  {intl.formatMessage({ id: "common.retry" })}
                </Button>
              )}
            </div>
          </PanelEmpty>
        ) : (
          <p className="m-auto text-ui-sm text-foreground-subtle" role="status">
            {intl.formatMessage({ id: "common.loading" })}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={TID_INBOX_DETAIL}>
      <InboxItemHeader
        item={item}
        onBack={onClose}
        onFinished={onFinished}
        refresh={query.refresh}
      />
      {issue ? (
        <PanelNotice
          tone="warning"
          className="mx-4 mt-3 shrink-0 @xl/inbox:mx-6"
          role="status"
          action={
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="text-foreground"
              onClick={() => void query.refresh()}
            >
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          }
        >
          {intl.formatMessage({ id: "inbox.detail.stale" })}
          <InboxIssueText issue={issue} />
        </PanelNotice>
      ) : null}
      <InboxThread
        item={item}
        messages={query.messages}
        hasEarlier={query.hasEarlier}
        loadingEarlier={query.loadingEarlier}
        onLoadEarlier={query.loadEarlier}
      />
      <InboxComposer item={item} onItem={query.accept} refresh={query.refresh} />
    </div>
  );
}

function InboxThread({
  item,
  messages,
  hasEarlier,
  loadingEarlier,
  onLoadEarlier,
}: {
  item: InboxItem;
  messages: readonly InboxMessage[];
  hasEarlier: boolean;
  loadingEarlier: boolean;
  /** 返回有没有读到。 */
  onLoadEarlier: () => Promise<boolean>;
}) {
  const text = useInboxText();
  const { hasModel, productName } = useInboxPage();
  const product = productName(item.conversation.connectorId);
  const scroller = useRef<HTMLDivElement>(null);
  const { before, current } = useSplitMessages(messages, item.firstMessageId);
  const [showBefore, setShowBefore] = useState(false);
  /** 用户点了“看原话”，还在找的那一条。 */
  const [soughtId, setSoughtId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  // 有摘要时从头看，没有时直接停在最新的一条。之后只有本来就在底部时才跟着新消息走。
  const lastId = messages.at(-1)?.id;
  const atBottom = useRef(!item.summary && item.todos.length === 0);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atBottom.current) element.scrollTop = element.scrollHeight;
  }, [lastId]);

  const showMessage = useCallback((messageId: string) => {
    setShowBefore(true);
    setSoughtId(messageId);
  }, []);
  const loadEarlier = useRef(onLoadEarlier);
  loadEarlier.current = onLoadEarlier;
  // 要找的那条可能还没有读出来，一页页往前翻，直到找到、翻完或读不到。点一次只跳一次。
  useEffect(() => {
    if (!soughtId) return;
    const target = scroller.current?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(soughtId)}"]`,
    );
    if (!target && hasEarlier) {
      void loadEarlier.current().then((loaded) => !loaded && setSoughtId(null));
      return;
    }
    setSoughtId(null);
    if (!target) {
      toast(text("message.gone"), { variant: "warning" });
      return;
    }
    setHighlightedId(soughtId);
    target.scrollIntoView({ block: "center" });
    // 翻了一会儿才找到的话，用户可能已经在打字了。
    if (!document.activeElement?.matches("input, textarea")) target.focus({ preventScroll: true });
  }, [hasEarlier, messages, soughtId, text]);
  useEffect(() => {
    if (!highlightedId) return;
    const timer = setTimeout(() => setHighlightedId(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlightedId]);

  // 平台要过一会儿才会把刚发的那条推回来，这期间先显示本机的记录，避免以为没有发。
  const { send } = item;
  const sentText =
    send?.status === "sent" &&
    !messages.some((message) => message.mine && message.sentAt >= send.startedAt - 1_000)
      ? send.text
      : null;
  // 开着这件事时发出去的，停在自己那条上；平台有时马上就推回来，所以按发送记录判断。
  const sentId = send?.status === "sent" ? send.requestId : null;
  const seenSentId = useRef(sentId);
  useLayoutEffect(() => {
    if (sentId === seenSentId.current) return;
    seenSentId.current = sentId;
    const element = scroller.current;
    if (element && sentId) element.scrollTop = element.scrollHeight;
  }, [sentId]);

  return (
    <div
      ref={scroller}
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 @xl/inbox:px-6"
      data-testid={TID_INBOX_THREAD}
      onScroll={(event) => {
        const element = event.currentTarget;
        atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
      }}
    >
      <InboxBrief summary={item.summary} todos={item.todos} onShowMessage={showMessage} />
      {hasModel && item.triage === "failed" ? (
        <p className="text-ui-sm text-foreground-subtle">{text("detail.triageFailed")}</p>
      ) : null}
      {showBefore ? (
        <>
          {hasEarlier ? (
            <Button
              type="button"
              variant="ghost"
              size="lg"
              className="self-center text-foreground-subtle"
              disabled={loadingEarlier}
              data-testid={TID_INBOX_EARLIER}
              onClick={() => void onLoadEarlier()}
            >
              {text("detail.loadEarlier")}
            </Button>
          ) : null}
          <InboxMessages messages={before} product={product} highlightedId={highlightedId} />
          {before.length > 0 ? (
            <div className="flex items-center gap-3 text-ui-sm text-foreground-subtle">
              <span className="h-px flex-1 bg-border" />
              {text("detail.itemStart")}
              <span className="h-px flex-1 bg-border" />
            </div>
          ) : null}
        </>
      ) : before.length > 0 || hasEarlier ? (
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="self-center text-foreground-subtle"
          data-testid={TID_INBOX_EARLIER}
          onClick={() => {
            setShowBefore(true);
            if (before.length === 0) void onLoadEarlier();
          }}
        >
          <ChevronDownIcon data-icon="inline-start" aria-hidden="true" />
          {text("detail.showBefore")}
        </Button>
      ) : null}
      <InboxMessages messages={current} product={product} highlightedId={highlightedId} />
      {sentText === null ? null : (
        <div className="flex max-w-[88%] flex-col items-end gap-1 self-end">
          <p className="px-1 text-ui-sm text-foreground-subtle">{text("detail.justSent")}</p>
          <div className="rounded-xl bg-selected px-3 py-2 text-ui-base leading-6 whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground select-text">
            {sentText}
          </div>
        </div>
      )}
    </div>
  );
}
