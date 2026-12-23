import { useState } from "react";
import type { ConnectorIssueCode, ConnectorLoginStep } from "@mcode/shared";
import { TID_CONNECTIONS_LOGIN_SUBMIT } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections } from "./connectionsController.js";
import { connectorIssueText, reportConnectorFailure } from "./connectorErrors.js";
import { useConnectorText } from "./connectorText.js";

/** 继续之前要用户同意的事，说明写在弹窗标题下面。不同意时用弹窗底部的取消。 */
export function LoginConfirmStep({
  loginId,
  step,
}: {
  loginId: string;
  step: Extract<ConnectorLoginStep, { kind: "confirm" }>;
}) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const { service } = useConnections();
  const [submitting, setSubmitting] = useState(false);
  const [issue, setIssue] = useState<ConnectorIssueCode | null>(null);

  const agree = async () => {
    setSubmitting(true);
    setIssue(null);
    try {
      await service.submitLogin({ loginId, kind: "confirm" });
    } catch (error) {
      setIssue(reportConnectorFailure("login-confirm", error));
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        size="lg"
        disabled={submitting}
        data-testid={TID_CONNECTIONS_LOGIN_SUBMIT}
        onClick={() => void agree()}
      >
        {text(step.action)}
      </Button>
      {issue ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {connectorIssueText(intl, issue)}
        </p>
      ) : null}
    </div>
  );
}
