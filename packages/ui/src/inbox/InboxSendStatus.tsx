import { useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import type { InboxSend } from "@mcode/shared";
import {
  TID_INBOX_SEND_DELIVERED,
  TID_INBOX_SEND_NOT_DELIVERED,
  TID_INBOX_SEND_STATUS,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useInboxFormats } from "./inboxFormat.js";
import { InboxPlainText } from "./InboxPlainText.js";
import { useInboxText } from "./inboxText.js";

/** 正在发送，或不知道有没有发出。发送和提问共用；不确定时只能由用户核对后决定。 */
export function InboxSendStatus({
  status,
  sentText,
  startedAt,
  product,
  onOpenPlatform,
  onResolve,
}: {
  status: Extract<InboxSend["status"], "sending" | "unknown">;
  sentText: string;
  startedAt: number;
  product: string;
  onOpenPlatform: (() => void) | null;
  /** 失败时调用方已经提示过，这里只恢复按钮。 */
  onResolve: (delivered: boolean) => Promise<void>;
}) {
  const text = useInboxText();
  const formats = useInboxFormats();
  const [busy, setBusy] = useState(false);
  const resolve = async (delivered: boolean) => {
    setBusy(true);
    await onResolve(delivered);
    setBusy(false);
  };
  const unknown = status === "unknown";
  return (
    <PanelNotice
      tone={unknown ? "warning" : "progress"}
      role="status"
      data-testid={TID_INBOX_SEND_STATUS}
      data-status={status}
    >
      <div className="flex flex-col gap-2">
        <div>
          <p className="flex items-center gap-1.5 font-medium">
            {unknown ? null : (
              <LoaderCircleIcon
                className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            )}
            {text(unknown ? "send.unknown.title" : "send.sending")}
          </p>
          {unknown ? (
            <p className="mt-0.5">
              {text("send.unknown.body", { product, time: formats.moment(startedAt) })}
            </p>
          ) : null}
        </div>
        <div className="max-h-28 overflow-y-auto border-l-2 border-current/30 pl-2 select-text">
          <InboxPlainText text={sentText} />
        </div>
        {unknown ? (
          <div className="flex flex-wrap gap-2">
            {onOpenPlatform ? (
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="text-foreground"
                onClick={onOpenPlatform}
              >
                {text("detail.openIn", { product })}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="text-foreground"
              disabled={busy}
              data-testid={TID_INBOX_SEND_DELIVERED}
              onClick={() => void resolve(true)}
            >
              {text("send.unknown.delivered")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="text-foreground"
              disabled={busy}
              data-testid={TID_INBOX_SEND_NOT_DELIVERED}
              onClick={() => void resolve(false)}
            >
              {text("send.unknown.notDelivered")}
            </Button>
          </div>
        ) : null}
      </div>
    </PanelNotice>
  );
}
