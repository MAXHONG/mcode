import { useRef, type ReactNode } from "react";
import { LoaderCircleIcon, SendIcon } from "lucide-react";
import { TID_INBOX_SEND_CONFIRM, TID_INBOX_SEND_DIALOG } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { InboxSendFailureText } from "./InboxIssueText.js";
import { InboxPlainText } from "./InboxPlainText.js";
import { useInboxText } from "./inboxText.js";
import type { ConfirmedSend, SendRequest } from "./useConfirmedSend.js";
import { useDialogFocusReturn } from "./useDialogFocusReturn.js";

export interface SendFacts {
  recipient: string;
  /** 收件人下面的一行，例如产品和组织；没有就不显示。 */
  recipientDetail: string | null;
  identity: string | null;
  text: string;
  /** 发出后能不能撤回。 */
  notice: string | null;
}

/** 发送前的确认。显示的就是要发出去的全部内容，回复和向智能体提问共用。 */
export function InboxSendDialog<Content>({
  send,
  title,
  facts,
  children,
}: {
  send: ConfirmedSend<Content>;
  title: string;
  facts: (content: Content) => SendFacts;
  /** 正文下面的补充，例如确认期间对方又发来的消息。 */
  children?: ReactNode;
}) {
  // 关闭动画期间 request 已经是 null，沿用上一次的内容，避免闪一下。
  const shown = useRef<SendRequest<Content> | null>(null);
  if (send.request) shown.current = send.request;
  const request = send.request ?? shown.current;
  const returnDialogFocus = useDialogFocusReturn(send.request !== null);

  return (
    <Dialog open={send.request !== null} onOpenChange={(open) => !open && send.close()}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col outline-none sm:max-w-lg"
        data-testid={TID_INBOX_SEND_DIALOG}
        data-phase={request?.phase}
        // 焦点不能一打开就落在发送按钮上，否则多按一次回车就发出去了。
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={returnDialogFocus}
      >
        {request ? (
          <SendBody
            title={title}
            facts={facts(request.content)}
            request={request}
            paused={send.paused}
            onConfirm={send.confirm}
            onClose={send.close}
          >
            {children}
          </SendBody>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function SendBody({
  title,
  facts,
  request,
  paused,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  facts: SendFacts;
  request: Pick<SendRequest<unknown>, "phase" | "notice" | "slow">;
  paused: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { phase, notice } = request;
  const waiting = phase !== "ready";
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8">{title}</DialogTitle>
        <DialogDescription>{text("send.description")}</DialogDescription>
      </DialogHeader>
      <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-0.5">
        {notice ? (
          <PanelNotice tone={notice.kind === "failed" ? "danger" : "warning"} role="alert">
            {notice.kind === "failed" ? (
              <InboxSendFailureText issue={notice.issue} />
            ) : (
              text(notice.kind === "changed" ? "send.changed" : "send.notSent")
            )}
          </PanelNotice>
        ) : null}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-ui-base">
          <dt className="text-foreground-subtle">{text("send.to")}</dt>
          <dd className="[overflow-wrap:anywhere] text-foreground">
            <span className="font-medium">{facts.recipient}</span>
            {facts.recipientDetail ? (
              <span className="block text-ui-sm text-foreground-subtle">
                {facts.recipientDetail}
              </span>
            ) : null}
          </dd>
          <dt className="text-foreground-subtle">{text("send.as")}</dt>
          <dd className="[overflow-wrap:anywhere] text-foreground">
            {facts.identity ?? text("send.asSelf")}
          </dd>
        </dl>
        <div className="flex flex-col gap-1.5">
          <span className="text-ui-sm text-foreground-subtle">{text("send.text")}</span>
          {/* 长正文在框里滚，会话、身份和能不能撤回一直看得到。 */}
          <div className="max-h-[40dvh] overflow-y-auto rounded-xl border border-border bg-surface px-3 py-2.5 text-ui-base leading-6 text-foreground select-text">
            <InboxPlainText text={facts.text} />
          </div>
        </div>
        {children}
        {facts.notice ? <p className="text-ui-sm text-foreground-subtle">{facts.notice}</p> : null}
        {waiting ? (
          <p
            className="flex items-start gap-2 text-ui-sm text-foreground-subtle"
            role="status"
            aria-live="polite"
          >
            <LoaderCircleIcon
              className="mt-0.5 size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span>
              {text(phase === "checking" ? "send.checking" : "send.sending")}
              {request.slow ? ` ${text("send.slow")}` : null}
            </span>
          </p>
        ) : null}
      </div>
      <DialogFooter className="flex-row flex-wrap items-center justify-end">
        <Button type="button" variant="outline" size="lg" onClick={onClose}>
          {intl.formatMessage({ id: waiting ? "common.close" : "common.cancel" })}
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={waiting}
          // 用 aria-disabled 而不是 disabled：内容换掉时焦点可能正在这个按钮上。
          aria-disabled={paused || undefined}
          className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          data-testid={TID_INBOX_SEND_CONFIRM}
          onClick={onConfirm}
        >
          <SendIcon data-icon="inline-start" aria-hidden="true" />
          {text(notice ? "send.confirmAgain" : "send.confirm")}
        </Button>
      </DialogFooter>
    </>
  );
}
