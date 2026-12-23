import { useState } from "react";
import { CopyIcon, LoaderCircleIcon, SendIcon, SparklesIcon, Undo2Icon } from "lucide-react";
import { hasBlanks, INBOX_LIMITS, type InboxItem } from "@mcode/shared";
import {
  TID_INBOX_COMPOSER,
  TID_INBOX_DRAFT_COPY,
  TID_INBOX_DRAFT_UNDO,
  TID_INBOX_REWRITE,
  TID_INBOX_REWRITE_INPUT,
  TID_INBOX_REWRITE_OPEN,
  TID_INBOX_SEND,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip, PanelNotice } from "@/panel-kit/index.js";
import type { DraftSession, DraftSnapshot, StoredDraft } from "./draftSession.js";
import { InboxCitations } from "./InboxCitations.js";
import { InboxDraftEditor } from "./InboxDraftEditor.js";
import { useInboxErrorToast } from "./inboxErrors.js";
import { InboxIssueText, InboxSendFailureText } from "./InboxIssueText.js";
import { MessageBubble } from "./InboxMessages.js";
import { useInboxPage } from "./inboxContext.js";
import { useOpenLink } from "./InboxPlainText.js";
import { InboxSendDialog } from "./InboxSendDialog.js";
import { InboxSendStatus } from "./InboxSendStatus.js";
import { useConversationTitle, useInboxText } from "./inboxText.js";
import { useInboxDraft } from "./useInboxDraft.js";
import { useReplySend } from "./useReplySend.js";

/** 回复区：草稿、改写、发送和发送结果。调用方按事项 id 设 key。 */
export function InboxComposer({
  item,
  onItem,
  refresh,
}: {
  item: InboxItem;
  onItem: (item: InboxItem) => void;
  refresh: () => Promise<void>;
}) {
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const { service, hasModel, productName } = useInboxPage();
  const showError = useInboxErrorToast();
  const openLink = useOpenLink();
  const { session, snapshot } = useInboxDraft({
    service,
    item,
    onItem,
    refresh: () => void refresh(),
  });
  const reply = useReplySend(item, { onItem, refresh });
  const [opening, setOpening] = useState(false);
  const { conversation, draftDetail: draft, send, sending } = item;
  const sentId = send?.status === "sent" ? send.requestId : null;
  /** 让 AI 改写之前的文字，可以退回去。记下当时发到哪一次：这一份发出去以后不再问要不要退回。 */
  const [replaced, setReplaced] = useState<{ text: string; sentId: string | null } | null>(null);
  const undo = replaced && replaced.sentId === sentId ? replaced.text : null;

  const product = productName(conversation.connectorId);
  const writing = isWriting(item, snapshot);
  const unavailable = "unavailable" in sending ? sending.unavailable : null;
  const pending = send?.status === "sending" || send?.status === "unknown" ? send : null;

  const openConfirm = async () => {
    if (opening || writing || snapshot.conflict || !canSend(snapshot.text)) return;
    setOpening(true);
    const stored = await session.flush();
    setOpening(false);
    if (stored) reply.open(stored);
  };

  const write = async (instruction: string | null): Promise<boolean> => {
    const before = snapshot.text;
    // 先存下来，重写从最新的文字开始，也才退得回去。
    if (!(await session.flush())) return false;
    try {
      onItem(await service.editDraft({ itemId: item.id, kind: "write", instruction }));
      setReplaced(before.trim() ? { text: before, sentId } : null);
      return true;
    } catch (error) {
      showError("draft-write", error);
      return false;
    }
  };

  const resolve = async (delivered: boolean) => {
    if (!send) return;
    try {
      await service.resolveSend({ requestId: send.requestId, delivered });
      await refresh();
    } catch (error) {
      showError("send-resolve", error);
    }
  };

  const title = titleOf(conversation);
  const url = conversation.url;
  return (
    <section
      aria-label={text("draft.region")}
      data-testid={TID_INBOX_COMPOSER}
      className="flex max-h-[58%] min-h-0 shrink-0 flex-col gap-2 border-t border-border bg-background px-4 py-3 @xl/inbox:px-6"
    >
      {pending ? (
        <div className="min-h-0 overflow-y-auto">
          <InboxSendStatus
            status={pending.status as "sending" | "unknown"}
            sentText={pending.text}
            startedAt={pending.startedAt}
            product={product}
            onOpenPlatform={url ? () => openLink(url) : null}
            onResolve={resolve}
          />
        </div>
      ) : (
        <>
          {/* 说明和资料多时在这里滚，下面的按钮一直看得到。 */}
          <div className="-mx-1 flex min-h-0 flex-col gap-2 overflow-y-auto px-1">
            <DraftHeader item={item} snapshot={snapshot} />
            {send?.status === "failed" ? (
              <PanelNotice tone="danger" role="status">
                <InboxSendFailureText issue={send.issue} />
              </PanelNotice>
            ) : null}
            {snapshot.conflict ? (
              <DraftConflict theirs={snapshot.conflict} session={session} />
            ) : null}
            <InboxDraftEditor
              value={snapshot.text}
              placeholder={text(writing ? "draft.writingHint" : "draft.placeholder")}
              onChange={(value) => {
                session.edit(value);
                // 马上存，让 AI 正在写的那份作废，不等它写完再来问留哪一份。
                if (writing) void session.flush();
              }}
              onSubmit={() => void openConfirm()}
            />
            <DraftProblems item={item} snapshot={snapshot} />
            <InboxCitations citations={snapshot.text.trim() && draft ? draft.citations : []} />
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {hasModel ? (
              <RewriteButton
                hasText={snapshot.text.trim().length > 0}
                writing={writing}
                onWrite={write}
              />
            ) : null}
            {undo !== null && undo !== snapshot.text && !writing ? (
              <Button
                type="button"
                variant="ghost"
                size="lg"
                className="text-foreground-subtle"
                data-testid={TID_INBOX_DRAFT_UNDO}
                onClick={() => {
                  session.edit(undo);
                  setReplaced(null);
                }}
              >
                <Undo2Icon data-icon="inline-start" aria-hidden="true" />
                {text("draft.undo")}
              </Button>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              {snapshot.text.trim() ? <CopyDraftButton value={snapshot.text} /> : null}
              <Button
                type="button"
                size="lg"
                disabled={
                  writing ||
                  unavailable !== null ||
                  snapshot.conflict !== null ||
                  !canSend(snapshot.text)
                }
                // 存草稿时用 aria-disabled 而不是 disabled：关掉确认框后焦点要回到这里。
                aria-disabled={opening || undefined}
                className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                data-testid={TID_INBOX_SEND}
                onClick={() => void openConfirm()}
              >
                <SendIcon data-icon="inline-start" aria-hidden="true" />
                {text("send.open")}
              </Button>
            </div>
          </div>
        </>
      )}
      <InboxSendDialog
        send={reply.send}
        title={text("send.title")}
        facts={(content) => ({
          recipient: title,
          recipientDetail: [product, text(`conversation.kind.${conversation.kind}`)].join(" · "),
          identity: content.identity,
          text: content.text,
          notice: content.notice,
        })}
      >
        {reply.send.request && reply.send.request.content.changes.length > 0 ? (
          <div className="flex flex-col gap-2">
            <span className="text-ui-sm text-foreground-subtle">{text("send.changes")}</span>
            {reply.send.request.content.changes.map((message) => (
              <MessageBubble key={message.id} message={message} product={product} />
            ))}
          </div>
        ) : null}
      </InboxSendDialog>
    </section>
  );
}

/** AI 正在写，用户还没有动手。一旦动手就按用户写的保存，AI 的那份由服务作废。 */
function isWriting(item: InboxItem, snapshot: DraftSnapshot): boolean {
  return item.draftDetail?.status === "writing" && !snapshot.dirty;
}

function canSend(value: string): boolean {
  return value.trim().length > 0 && value.length <= INBOX_LIMITS.maxSendChars && !hasBlanks(value);
}

/** 谁写的、存下来没有。 */
function DraftHeader({ item, snapshot }: { item: InboxItem; snapshot: DraftSnapshot }) {
  const text = useInboxText();
  const draft = item.draftDetail;
  const writing = isWriting(item, snapshot);
  const byAi = draft?.writtenBy === "ai" && !snapshot.dirty && snapshot.text.trim().length > 0;
  const problem = snapshot.issue && snapshot.issue.code !== "text-too-long" ? snapshot.issue : null;
  return (
    <div className="flex min-h-5 items-center gap-2 text-ui-sm">
      <span className="font-medium text-foreground">{text("draft.title")}</span>
      {writing ? (
        <span className="flex items-center gap-1.5 text-foreground-subtle" role="status">
          <LoaderCircleIcon
            className="size-3.5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {text("draft.writing")}
        </span>
      ) : byAi ? (
        <PanelChip tone="progress">{text("draft.byAi")}</PanelChip>
      ) : null}
      <span
        className={`ml-auto min-w-0 text-right ${problem ? "text-destructive" : "text-foreground-subtle"}`}
        role="status"
      >
        {problem
          ? text("draft.saveFailed")
          : snapshot.conflict
            ? null
            : snapshot.saving || snapshot.dirty
              ? text("draft.saving")
              : draft && !writing && snapshot.text.trim()
                ? text("draft.saved")
                : null}
      </span>
    </div>
  );
}

/** 现在不能发、或发之前要知道的事。一次只列真的有的。 */
function DraftProblems({ item, snapshot }: { item: InboxItem; snapshot: DraftSnapshot }) {
  const text = useInboxText();
  const { draftDetail: draft, sending } = item;
  const over = snapshot.text.length - INBOX_LIMITS.maxSendChars;
  const hasText = snapshot.text.trim().length > 0;
  return (
    <>
      {"unavailable" in sending ? (
        <PanelNotice tone="neutral" role="status">
          {sending.unavailable.code === "send-unavailable" ? (
            text("send.unavailable")
          ) : sending.unavailable.code === "account-paused" ? (
            text("issue.account-paused")
          ) : (
            <>
              {text("send.unavailableBecause")}
              <InboxIssueText issue={sending.unavailable} />
            </>
          )}
        </PanelNotice>
      ) : null}
      {over > 0 ? (
        <PanelNotice tone="warning" role="status">
          {text("draft.tooLong", { max: INBOX_LIMITS.maxSendChars, over })}
        </PanelNotice>
      ) : null}
      {draft?.status === "failed" ? (
        <PanelNotice tone="warning" role="status">
          {text("draft.writeFailed")}
          <InboxIssueText issue={draft.issue ?? { code: "internal" }} />
        </PanelNotice>
      ) : null}
      {draft?.status === "ready" && draft.issue?.code === "library-unavailable" && hasText ? (
        <PanelNotice tone="neutral" role="status">
          {text("draft.libraryUnavailable")}
        </PanelNotice>
      ) : null}
      {draft?.outdated && draft.status === "ready" && hasText ? (
        <PanelNotice tone="warning" role="status">
          {text("draft.outdated")}
        </PanelNotice>
      ) : null}
    </>
  );
}

function DraftConflict({ theirs, session }: { theirs: StoredDraft; session: DraftSession }) {
  const text = useInboxText();
  return (
    <PanelNotice tone="warning" role="alert">
      <p className="font-medium">
        {text(theirs.text.trim() ? "draft.conflict" : "draft.conflictRemoved")}
      </p>
      {theirs.text.trim() ? (
        <p className="mt-1 max-h-24 overflow-y-auto border-l-2 border-current/30 pl-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {theirs.text}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="text-foreground"
          onClick={() => session.resolve("mine")}
        >
          {text("draft.keepMine")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="text-foreground"
          onClick={() => session.resolve("theirs")}
        >
          {text("draft.keepTheirs")}
        </Button>
      </div>
    </PanelNotice>
  );
}

function CopyDraftButton({ value }: { value: string }) {
  const text = useInboxText();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast(text("draft.copied"), { variant: "success" });
    } catch {
      // 局域网 http 页面没有剪贴板权限。
      toast(text("draft.copyFailed"), { variant: "warning" });
    }
  };
  return (
    <Button
      type="button"
      variant="ghost"
      size="lg"
      className="text-foreground-subtle"
      data-testid={TID_INBOX_DRAFT_COPY}
      onClick={() => void copy()}
    >
      <CopyIcon data-icon="inline-start" aria-hidden="true" />
      {text("draft.copy")}
    </Button>
  );
}

/** “让 AI 写”和“让 AI 改”：点开后填一句要求，不填也行。 */
function RewriteButton({
  hasText,
  writing,
  onWrite,
}: {
  hasText: boolean;
  writing: boolean;
  onWrite: (instruction: string | null) => Promise<boolean>;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const wanted = instruction.trim();
  const label = text(hasText ? "draft.rewrite" : "draft.write");

  const submit = async () => {
    if (busy || writing || (hasText && !wanted)) return;
    setBusy(true);
    const started = await onWrite(wanted || null);
    setBusy(false);
    if (!started) return;
    setOpen(false);
    setInstruction("");
  };

  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="lg"
        disabled={writing}
        data-testid={TID_INBOX_REWRITE_OPEN}
        onClick={() => setOpen(true)}
      >
        <SparklesIcon data-icon="inline-start" aria-hidden="true" />
        {label}
      </Button>
    );
  }
  return (
    <form
      className="flex w-full items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Input
        autoFocus
        size="lg"
        className="min-w-0 flex-1 compact-web:text-mobile-input-safe"
        value={instruction}
        maxLength={INBOX_LIMITS.maxInstructionChars}
        placeholder={text(hasText ? "draft.rewriteHint" : "draft.writeHint")}
        aria-label={label}
        data-testid={TID_INBOX_REWRITE_INPUT}
        onChange={(event) => setInstruction(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          setOpen(false);
        }}
      />
      <Button type="button" variant="ghost" size="lg" onClick={() => setOpen(false)}>
        {intl.formatMessage({ id: "common.cancel" })}
      </Button>
      <Button
        type="submit"
        variant="outline"
        size="lg"
        disabled={busy || writing || (hasText && !wanted)}
        data-testid={TID_INBOX_REWRITE}
      >
        {label}
      </Button>
    </form>
  );
}
