import { useMemo, type ReactNode } from "react";
import { FileIcon, ImageIcon, LockIcon, MicIcon, type LucideIcon } from "lucide-react";
import type { InboxMessage } from "@mcode/shared";
import { TID_INBOX_MESSAGE, testId } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { formatAttachmentSize } from "@/lib/chatAttachmentMetadata.js";
import { useInboxFormats } from "./inboxFormat.js";
import { InboxPlainText } from "./InboxPlainText.js";
import { noTextId, useInboxText } from "./inboxText.js";

function isSameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

/** 从早到晚的一段对话。日期变了就插一行日期。 */
export function InboxMessages({
  messages,
  product,
  highlightedId = null,
}: {
  messages: readonly InboxMessage[];
  /** 消息所在的产品，例如“钉钉”。读不到内容时告诉用户去哪里看。 */
  product: string;
  /** 从待办或要点跳过来时，标一下是哪一条。 */
  highlightedId?: string | null;
}) {
  const formats = useInboxFormats();
  return (
    <ol className="flex flex-col gap-3">
      {messages.map((message, index) => {
        const previous = messages[index - 1];
        return (
          <li key={message.id} className="flex flex-col gap-3">
            {previous && isSameDay(previous.sentAt, message.sentAt) ? null : (
              <p className="text-center text-ui-sm text-foreground-subtle">
                {formats.day(message.sentAt)}
              </p>
            )}
            <MessageBubble
              message={message}
              product={product}
              highlighted={message.id === highlightedId}
            />
          </li>
        );
      })}
    </ol>
  );
}

export function MessageBubble({
  message,
  product,
  highlighted = false,
}: {
  message: InboxMessage;
  product: string;
  highlighted?: boolean;
}) {
  const text = useInboxText();
  const formats = useInboxFormats();
  const { mine, quote } = message;
  const marks = [
    message.sentHere === "auto-reply"
      ? text("message.autoReply")
      : message.sentHere === "confirmed"
        ? text("message.sentHere")
        : null,
    message.autoReplyRule,
    !mine && message.mentionsMe ? text("message.mentionsMe") : null,
    message.edited && !message.recalled ? text("message.edited") : null,
  ].filter(Boolean);

  if (message.kind === "system") {
    return (
      <p
        className="text-center text-ui-sm [overflow-wrap:anywhere] text-foreground-subtle"
        data-testid={testId(TID_INBOX_MESSAGE, message.id)}
        data-message-id={message.id}
        tabIndex={-1}
      >
        {message.text}
      </p>
    );
  }
  return (
    <div
      className={cn(
        "flex max-w-[min(40rem,88%)] flex-col gap-1 rounded-xl outline-none",
        mine ? "items-end self-end" : "items-start self-start",
      )}
      data-testid={testId(TID_INBOX_MESSAGE, message.id)}
      data-message-id={message.id}
      tabIndex={-1}
    >
      <p className="flex max-w-full flex-wrap items-baseline gap-x-2 px-1 text-ui-sm text-foreground-subtle">
        <span className="min-w-0 truncate font-medium text-foreground">
          {mine ? text("message.me") : (message.senderName ?? text("message.unknownSender"))}
        </span>
        <time dateTime={new Date(message.sentAt).toISOString()} className="tabular-nums">
          {formats.clock(message.sentAt)}
        </time>
        {marks.length > 0 ? (
          <span className="min-w-0 [overflow-wrap:anywhere]">{marks.join(" · ")}</span>
        ) : null}
      </p>
      <div
        className={cn(
          "flex max-w-full min-w-0 flex-col gap-1.5 rounded-xl px-3 py-2 text-ui-base leading-6 text-foreground transition-shadow select-text",
          mine ? "bg-selected" : "bg-surface",
          highlighted && "ring-2 ring-input-border-focused",
        )}
      >
        {quote && !message.recalled ? (
          <blockquote className="line-clamp-3 border-l-2 border-border pl-2 text-ui-sm [overflow-wrap:anywhere] text-foreground-subtle">
            {quote.senderName ? text("list.sender", { name: quote.senderName }) : null}
            {quote.text}
          </blockquote>
        ) : null}
        <MessageContent message={message} product={product} />
      </div>
    </div>
  );
}

const NO_TEXT_ICONS: Partial<Record<InboxMessage["kind"], LucideIcon>> = {
  encrypted: LockIcon,
  image: ImageIcon,
  audio: MicIcon,
};

function MessageContent({ message, product }: { message: InboxMessage; product: string }) {
  const text = useInboxText();
  const { kind, recalled } = message;
  const Icon = recalled ? undefined : NO_TEXT_ICONS[kind];
  const reason = (
    <Quiet>
      {Icon ? <Icon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
      {text(noTextId(message, message.mine), { product })}
    </Quiet>
  );
  if (recalled || kind === "encrypted") return reason;
  return (
    <>
      {message.text ? (
        <InboxPlainText text={message.text} />
      ) : message.attachments.length === 0 ? (
        reason
      ) : null}
      {message.truncated ? <Quiet>{text("message.truncated", { product })}</Quiet> : null}
      <Attachments attachments={message.attachments} />
    </>
  );
}

function Attachments({ attachments }: Pick<InboxMessage, "attachments">) {
  if (attachments.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1">
      {attachments.map((attachment, index) => (
        <li key={index} className="flex min-w-0 items-center gap-1.5 text-ui-sm">
          <FileIcon className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{attachment.name}</span>
          {attachment.sizeBytes === null ? null : (
            <span className="shrink-0 tabular-nums text-foreground-subtle">
              {formatAttachmentSize(attachment.sizeBytes)}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-ui-sm text-foreground-subtle">{children}</span>
  );
}

/** 事项开始之前的对话和事项里的对话。服务没有给出起点时全部算事项里的。 */
export function useSplitMessages(messages: readonly InboxMessage[], firstMessageId: string) {
  return useMemo(() => {
    const start = Math.max(
      0,
      messages.findIndex((message) => message.id === firstMessageId),
    );
    return { before: messages.slice(0, start), current: messages.slice(start) };
  }, [firstMessageId, messages]);
}
