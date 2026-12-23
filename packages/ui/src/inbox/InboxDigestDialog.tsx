import { useMemo, useState } from "react";
import {
  TID_INBOX_DIGEST_DIALOG,
  TID_INBOX_DIGEST_RANGE,
  TID_INBOX_DIGEST_SAVE,
  testId,
} from "@mcode/shared/test-ids";
import type { InboxConversationRef } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { InboxConversationPicker } from "./InboxConversationPicker.js";
import { InboxDialog } from "./InboxDialog.js";
import { useInboxErrorToast } from "./inboxErrors.js";
import { useInboxPage } from "./inboxContext.js";
import { useConversationTitle, useInboxText } from "./inboxText.js";

type RangeId = "today" | "yesterday" | "days3" | "days7";
const RANGES: readonly RangeId[] = ["today", "yesterday", "days3", "days7"];

function rangeOf(id: RangeId): { from: number; to: number } {
  const now = Date.now();
  const dayStart = (daysAgo: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() - daysAgo);
    return date.setHours(0, 0, 0, 0);
  };
  switch (id) {
    case "today":
      return { from: dayStart(0), to: now };
    case "yesterday":
      return { from: dayStart(1), to: dayStart(0) };
    case "days3":
      return { from: dayStart(2), to: now };
    case "days7":
      return { from: dayStart(6), to: now };
  }
}

/** 选一个会话和一段时间，马上写一份摘要。 */
export function InboxDigestDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const { service } = useInboxPage();
  const showError = useInboxErrorToast();
  const [picked, setPicked] = useState<InboxConversationRef | null>(null);
  const [range, setRange] = useState<RangeId>("today");
  const [saving, setSaving] = useState(false);
  const selected = useMemo(() => new Set(picked ? [picked.id] : []), [picked]);

  const create = async () => {
    if (!picked || saving) return;
    setSaving(true);
    try {
      await service.createDigest({ conversationId: picked.id, ...rangeOf(range) });
      await onCreated();
      onClose();
    } catch (error) {
      showError("digest-create", error);
      setSaving(false);
    }
  };

  return (
    <InboxDialog
      open
      onClose={onClose}
      title={text("digests.create")}
      description={text("digests.createDescription")}
      testId={TID_INBOX_DIGEST_DIALOG}
      footer={
        <>
          <Button type="button" variant="outline" size="lg" onClick={onClose}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={!picked || saving}
            data-testid={TID_INBOX_DIGEST_SAVE}
            onClick={() => void create()}
          >
            {text("digests.start")}
          </Button>
        </>
      }
    >
      <InboxConversationPicker accountId={null} selected={selected} onToggle={setPicked} />
      {/* 换了搜索词之后，选中的可能不在上面的列表里。 */}
      <p className="text-ui-sm [overflow-wrap:anywhere] text-foreground-subtle" role="status">
        {picked
          ? text("conversations.picked", { name: titleOf(picked) })
          : text("conversations.pickNone")}
      </p>
      <div className="flex flex-wrap gap-1" role="group" aria-label={text("digests.range")}>
        {RANGES.map((id) => (
          <Button
            key={id}
            type="button"
            variant="ghost"
            size="lg"
            aria-pressed={range === id}
            data-testid={testId(TID_INBOX_DIGEST_RANGE, id)}
            className={cn(
              range === id
                ? "bg-selected text-foreground hover:bg-selected"
                : "text-foreground-subtle",
            )}
            onClick={() => setRange(id)}
          >
            {text(`digests.range.${id}`)}
          </Button>
        ))}
      </div>
    </InboxDialog>
  );
}
