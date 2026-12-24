import type { ConnectorDescriptor } from "@mcode/shared";
import { TID_CONNECTIONS_LOGIN, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections, usePending } from "./connectionsController.js";
import type { LoginOutcome } from "./connectorGrants.js";
import { OpenInboxButton } from "./OpenInboxButton.js";

/** 登录成功后接着能做的事，最多一个主按钮。登录窗口和卡片上的提示用同一份。 */
export function LoginOutcomeActions({
  connector,
  loginId,
  outcome,
  size,
}: {
  connector: ConnectorDescriptor;
  loginId: string;
  outcome: LoginOutcome;
  size?: "lg";
}) {
  const { intl } = useMcodeIntl();
  const { show, close, beginLogin, dismissLogin, onOpenInbox } = useConnections();
  const [pending, track] = usePending();
  const text = (id: string) => intl.formatMessage({ id: `connections.${id}` });
  const { accountId, resumable } = outcome;
  const dismiss = () => {
    close();
    void dismissLogin(loginId);
  };
  const openSources = (purpose: "first" | "change") => {
    show({ kind: "sources", connector, accountId, purpose });
    void dismissLogin(loginId);
  };

  const choose = outcome.chooseSources || outcome.moreSources;
  const resume = !choose && resumable.length > 0;
  const inbox = outcome.openInbox && onOpenInbox !== null;
  const button = { type: "button", size, disabled: pending } as const;
  return (
    <>
      {outcome.sources && outcome.sources.added > 0 ? (
        <Button
          {...button}
          variant="outline"
          data-testid={testId(TID_CONNECTIONS_LOGIN, "change")}
          onClick={() => openSources("change")}
        >
          {text("login.change")}
        </Button>
      ) : null}
      {inbox ? (
        <OpenInboxButton
          size={size}
          variant={choose || resume ? "outline" : "default"}
          onBeforeOpen={dismiss}
        />
      ) : null}
      <Button
        {...button}
        variant={choose || resume || inbox ? "outline" : "default"}
        data-testid={testId(TID_CONNECTIONS_LOGIN, "done")}
        onClick={dismiss}
      >
        {text("login.done")}
      </Button>
      {choose ? (
        <Button
          {...button}
          data-testid={testId(TID_CONNECTIONS_LOGIN, "choose")}
          onClick={() => openSources("first")}
        >
          {text("source.choose")}
        </Button>
      ) : resume ? (
        <Button
          {...button}
          data-testid={testId(TID_CONNECTIONS_LOGIN, "more")}
          onClick={() =>
            void track(() =>
              beginLogin(connector, { connectorId: connector.id, accountId, grants: resumable }),
            )
          }
        >
          {text("login.resumeGrants")}
        </Button>
      ) : null}
    </>
  );
}
