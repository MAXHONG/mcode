import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { connectorIssueText } from "../connectorErrors.js";
import { useAccountName, useConnectorFormats } from "../connectorText.js";
import { DisposalChoice } from "../DisposalChoice.js";
import { WaitingText } from "../WaitingText.js";
import type { PluginAccountRemoval } from "./usePluginAccountRemoval.js";
import { usePluginText } from "./usePluginView.js";

/** 卸载插件的确认窗口里：会移除哪些账号，已同步的文档怎么办。 */
export function PluginAccountRemovalNote({ removal }: { removal: PluginAccountRemoval }) {
  const { intl } = useMcodeIntl();
  const text = usePluginText();
  const formats = useConnectorFormats();
  const nameOf = useAccountName();
  const { accounts, preview, issue, documents } = removal;
  if (!accounts) return <p className="text-ui-base">{text("uninstall.elsewhere")}</p>;
  if (accounts.length === 0) return null;
  const names = accounts
    .map((account) =>
      // 好几个账号连着写，名字和组织之间再用逗号就分不清了。
      account.name && account.organization
        ? text("uninstall.account", { name: account.name, organization: account.organization })
        : nameOf(account).full,
    )
    .join(intl.formatMessage({ id: "connections.plugins.uninstall.separator" }));
  return (
    <div className="flex flex-col gap-3 text-left text-ui-base text-foreground">
      <p className="wrap-anywhere">
        {text("uninstall.accounts", { count: formats.count(accounts.length), names })}
      </p>
      {preview ? (
        <DisposalChoice
          preview={preview}
          value={documents}
          disabled={removal.removing}
          onChange={removal.chooseDocuments}
        />
      ) : issue ? (
        <PanelNotice
          tone="danger"
          role="alert"
          action={
            <Button type="button" variant="outline" onClick={removal.retry}>
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          }
        >
          {intl.formatMessage(
            { id: "connections.removal.previewFailed" },
            { reason: connectorIssueText(intl, issue) },
          )}
        </PanelNotice>
      ) : (
        <WaitingText>{intl.formatMessage({ id: "connections.removal.counting" })}</WaitingText>
      )}
      {removal.hasMessages ? (
        <p className="text-ui-sm text-foreground-subtle">{text("uninstall.messages")}</p>
      ) : null}
    </div>
  );
}
