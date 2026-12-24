import { useId, useState, type FormEvent } from "react";
import { ChevronRightIcon } from "lucide-react";
import type { ConnectorDescriptor, ConnectorIssueCode, ConnectorLoginStep } from "@mcode/shared";
import {
  TID_CONNECTIONS_LOGIN_ADDRESS,
  TID_CONNECTIONS_LOGIN_PASTE,
  TID_CONNECTIONS_LOGIN_SUBMIT,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { Input } from "@/components/ui/input.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections } from "./connectionsController.js";
import { connectorIssueText, reportConnectorFailure } from "./connectorErrors.js";
import { isOfficialLoginUrl } from "./connectorView.js";
import { LoginCountdown, OpenLoginPageButton } from "./LoginLink.js";
import { WaitingText } from "./WaitingText.js";

export function LoginBrowserStep({
  connector,
  loginId,
  step,
}: {
  connector: ConnectorDescriptor;
  loginId: string;
  step: Extract<ConnectorLoginStep, { kind: "browser" }>;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `connections.login.${id}` });
  if (!isOfficialLoginUrl(step.url, connector.loginHosts)) {
    return <PanelNotice tone="danger">{text("unofficialLink")}</PanelNotice>;
  }
  return (
    <div className="flex flex-col gap-4">
      {step.continued ? <p className="text-foreground">{text("continued")}</p> : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <OpenLoginPageButton
          url={step.url}
          // 浏览器里已经有这一页了，再点会多开一份，只在没看到时用。
          {...(step.continued ? { variant: "outline", label: text("openAgain") } : {})}
        />
        <WaitingText>{text("waitingBrowser")}</WaitingText>
        <LoginCountdown expiresAt={step.expiresAt} />
      </div>
      <Collapsible className="rounded-xl border border-border">
        <CollapsibleTrigger
          className="group/paste flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-ui-base text-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-input-border-focused/30"
          data-testid={TID_CONNECTIONS_LOGIN_PASTE}
        >
          <ChevronRightIcon
            className="size-4 shrink-0 text-foreground-subtle transition-transform group-data-[state=open]/paste:rotate-90"
            aria-hidden="true"
          />
          {text("pasteTitle")}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <PasteAddress loginId={loginId} callbackUrl={step.callbackUrl} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

/** 地址里带一次性授权码：只在提交时经过界面，提交成功后清空。 */
function PasteAddress({ loginId, callbackUrl }: { loginId: string; callbackUrl: string }) {
  const { intl } = useMcodeIntl();
  const { service } = useConnections();
  const id = useId();
  const [address, setAddress] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [issue, setIssue] = useState<ConnectorIssueCode | null>(null);
  const text = (key: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.login.${key}` }, values);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const url = address.trim();
    if (!url || submitting) return;
    setSubmitting(true);
    setIssue(null);
    try {
      await service.submitLogin({ loginId, kind: "callback", url });
      setAddress("");
    } catch (error) {
      setIssue(reportConnectorFailure("login-address", error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="flex flex-col gap-2 px-3 pt-1 pb-3" onSubmit={(event) => void submit(event)}>
      <label htmlFor={id} className="text-ui-sm text-foreground-subtle">
        {text("pasteDescription")}
      </label>
      <p className="break-all text-ui-sm text-foreground-subtle select-text">
        {text("pasteExample", { url: callbackUrl })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          size="lg"
          value={address}
          disabled={submitting}
          autoComplete="off"
          spellCheck={false}
          placeholder={text("pastePlaceholder")}
          aria-invalid={issue !== null}
          aria-describedby={issue ? `${id}-issue` : undefined}
          className="min-w-40 flex-1 compact-web:text-mobile-input-safe"
          data-testid={TID_CONNECTIONS_LOGIN_ADDRESS}
          onChange={(event) => {
            setAddress(event.target.value);
            setIssue(null);
          }}
        />
        <Button
          type="submit"
          size="lg"
          variant="outline"
          disabled={submitting || !address.trim()}
          data-testid={TID_CONNECTIONS_LOGIN_SUBMIT}
        >
          {text("pasteSubmit")}
        </Button>
      </div>
      {issue ? (
        <p id={`${id}-issue`} role="alert" className="text-ui-sm text-destructive">
          {connectorIssueText(intl, issue)}
        </p>
      ) : null}
    </form>
  );
}
