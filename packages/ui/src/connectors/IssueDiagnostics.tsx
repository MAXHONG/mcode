import { useEffect, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import type { ConnectorIssue } from "@mcode/shared";
import { TID_CONNECTIONS_LOGIN, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

const COPIED_FEEDBACK_MS = 2_000;

/** 找人排查时用。只有这几项，都不带授权码、令牌、姓名和网址。 */
export function IssueDiagnostics({
  connectorId,
  issue,
}: {
  connectorId: string;
  issue: ConnectorIssue;
}) {
  const { intl } = useMcodeIntl();
  const [seenAt] = useState(() => new Date().toISOString());
  const [copied, setCopied] = useState(false);
  const text = (id: string) => intl.formatMessage({ id: `connections.diagnostics.${id}` });
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    const lines = [
      `connector: ${connectorId}`,
      `code: ${issue.code}`,
      ...(issue.detail ? [`detail: ${issue.detail}`] : []),
      ...(issue.traceId ? [`traceId: ${issue.traceId}`] : []),
      `time: ${seenAt}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(true);
    } catch {
      toast(text("copyFailed"), { variant: "warning" });
    }
  };

  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
      <Button
        type="button"
        variant="outline"
        data-testid={testId(TID_CONNECTIONS_LOGIN, "diagnostics")}
        onClick={() => void copy()}
      >
        <Icon data-icon="inline-start" aria-hidden="true" />
        {text(copied ? "copied" : "copy")}
      </Button>
      <span className="min-w-0 text-ui-sm text-foreground-subtle">{text("contents")}</span>
    </div>
  );
}
