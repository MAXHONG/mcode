import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import type { ConnectorIssue } from "@mcode/shared";
import { TID_CONNECTIONS_ADMIN_COPY } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

const COPIED_FEEDBACK_MS = 2_000;

/** 组织限制了钉钉官方工具时，卡在哪一步。没有写明是哪一步的，不知道该请管理员开什么。 */
const BLOCKED_AT = ["org-switch", "channel", "user", "other"] as const;
type BlockedAt = (typeof BLOCKED_AT)[number];

export function needsAdminRequest(
  issue: ConnectorIssue,
): issue is ConnectorIssue & { detail: BlockedAt } {
  return issue.code === "blocked-by-admin" && BLOCKED_AT.some((reason) => reason === issue.detail);
}

/** 用户自己解决不了，给他一段可以原样转发给管理员的话。 */
export function AdminRequest({ reason }: { reason: BlockedAt }) {
  const { intl } = useMcodeIntl();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.admin.${id}` }, values);
  // 三层设置是一层一层拦的，只开这一层，下次会卡在下一层，因此每次都把要开的写全。
  const message = text("message", { situation: text(`situation.${reason}`) });
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
    } catch {
      toast(text("copyFailed"), { variant: "warning" });
      return;
    }
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
  };

  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <span className="mt-2 flex flex-col items-start gap-2 text-ui-sm">
      <span>{text("hint")}</span>
      <span className="block max-h-64 w-full overflow-y-auto rounded-lg border border-border bg-background px-3 py-2 break-words whitespace-pre-line text-foreground select-text">
        {message}
      </span>
      <Button
        type="button"
        variant="outline"
        data-testid={TID_CONNECTIONS_ADMIN_COPY}
        onClick={() => void copy()}
      >
        <Icon data-icon="inline-start" aria-hidden="true" />
        {text(copied ? "copied" : "copy")}
      </Button>
      <span>{text("effective")}</span>
    </span>
  );
}
