import { useCallback, useEffect, useId, useState } from "react";
import type {
  ConnectorAccount,
  ConnectorDocumentDisposal,
  ConnectorIssueCode,
  ConnectorRemovalPreview,
  ConnectorSource,
} from "@mcode/shared";
import {
  TID_CONNECTIONS_REMOVAL_CHOICE,
  TID_CONNECTIONS_REMOVAL_CONFIRM,
  TID_CONNECTIONS_REMOVAL_SITES,
  testId,
} from "@mcode/shared/test-ids";
import { useCompanySitesSignOut } from "@/company-sites/index.js";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections, usePending } from "./connectionsController.js";
import { connectorIssueText, reportConnectorFailure } from "./connectorErrors.js";
import { useConnectorFormats } from "./connectorText.js";
import { DialogScroll } from "./DialogScroll.js";
import { useSignsInInApp } from "./useSignsInInApp.js";
import { WaitingText } from "./WaitingText.js";

/** 停止同步一个来源，或移除整个账号（source 为 null）。先读数量，再让用户决定文档怎么处理。 */
export function RemovalDialog({
  account,
  source,
}: {
  account: ConnectorAccount;
  source: ConnectorSource | null;
}) {
  const { intl } = useMcodeIntl();
  const { overview, close, run } = useConnections();
  const connector = overview.connectors.find((item) => item.id === account.connectorId) ?? null;
  const [pending, track] = usePending();
  const { preview, issue, reload } = useRemovalPreview(source?.id ?? null, account.id);
  const [documents, setDocuments] = useState<ConnectorDocumentDisposal>("remove");
  const signsInInApp = useSignsInInApp(connector) && source === null;
  const [withSites, setWithSites] = useState(true);
  const signOutOfSites = useCompanySitesSignOut();
  const kind = source ? "source" : "account";
  const text = (id: string) =>
    intl.formatMessage(
      { id: `connections.removal.${id}` },
      { name: source?.name ?? account.name ?? account.organization ?? "" },
    );

  const confirm = async () => {
    const done = await run(source ? "stop-source" : "remove-account", (service) =>
      source
        ? service.editSource({ kind: "remove", sourceId: source.id, documents })
        : service.editAccount({ kind: "remove", accountId: account.id, documents }),
    );
    if (!done) return;
    if (signsInInApp && withSites) await signOutOfSites();
    close();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8 break-words">{text(`${kind}Title`)}</DialogTitle>
        <DialogDescription>{text(`${kind}Description`)}</DialogDescription>
      </DialogHeader>
      <DialogScroll>
        {preview ? (
          <DisposalChoice
            preview={preview}
            value={documents}
            disabled={pending}
            onChange={setDocuments}
          />
        ) : issue ? (
          <PanelNotice
            tone="danger"
            role="alert"
            action={
              <Button type="button" variant="outline" onClick={reload}>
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
          <WaitingText className="py-4">{text("counting")}</WaitingText>
        )}
        {source === null && connector?.capabilities.messages ? (
          <p className="text-ui-sm text-foreground-subtle">{text("messages")}</p>
        ) : null}
        {signsInInApp ? (
          <label className="flex items-start gap-3">
            <Checkbox
              checked={withSites}
              disabled={pending}
              className="mt-1"
              data-testid={TID_CONNECTIONS_REMOVAL_SITES}
              onCheckedChange={(checked) => setWithSites(checked === true)}
            />
            <span className="min-w-0 flex-1">
              <span className="block text-ui-base text-foreground">
                {intl.formatMessage({ id: "connections.signOut.sites" })}
              </span>
              <span className="mt-0.5 block text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "connections.signOut.sitesDescription" })}
              </span>
            </span>
          </label>
        ) : null}
      </DialogScroll>
      <DialogFooter>
        <Button type="button" variant="outline" size="lg" disabled={pending} onClick={close}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="lg"
          disabled={pending || preview === null}
          data-testid={TID_CONNECTIONS_REMOVAL_CONFIRM}
          onClick={() => void track(confirm)}
        >
          {text(`${kind}Confirm`)}
        </Button>
      </DialogFooter>
    </>
  );
}

function DisposalChoice({
  preview,
  value,
  disabled,
  onChange,
}: {
  preview: ConnectorRemovalPreview;
  value: ConnectorDocumentDisposal;
  disabled: boolean;
  onChange(value: ConnectorDocumentDisposal): void;
}) {
  const { intl } = useMcodeIntl();
  const formats = useConnectorFormats();
  const id = useId();
  const { removable, userEdited, inOtherSources } = preview;
  const text = (key: string, count = 0) =>
    intl.formatMessage({ id: `connections.removal.${key}` }, { count: formats.count(count) });
  const others =
    inOtherSources > 0 ? (
      <p className="text-ui-sm text-foreground-subtle">{text("inOtherSources", inOtherSources)}</p>
    ) : null;

  if (removable + userEdited === 0) {
    return (
      <>
        <p className="text-foreground-subtle">{text("nothing")}</p>
        {others}
      </>
    );
  }
  const options = [
    {
      value: "remove",
      title: text("remove"),
      lines: [
        text("removeCount", removable),
        ...(userEdited > 0 ? [text("keepEdited", userEdited)] : []),
      ],
    },
    { value: "keep", title: text("keep"), lines: [text("keepCount", removable + userEdited)] },
  ] as const;

  return (
    <>
      <RadioGroup
        aria-label={text("choice")}
        value={value}
        disabled={disabled}
        onValueChange={(next) => onChange(next as ConnectorDocumentDisposal)}
        className="gap-0 divide-y divide-border overflow-hidden rounded-xl border border-border"
      >
        {options.map((option) => (
          <label
            key={option.value}
            htmlFor={`${id}-${option.value}`}
            className="flex items-start gap-3 px-3 py-2.5"
          >
            <RadioGroupItem
              id={`${id}-${option.value}`}
              value={option.value}
              className="mt-0.5 shrink-0"
              data-testid={testId(TID_CONNECTIONS_REMOVAL_CHOICE, option.value)}
            />
            <span className="min-w-0 flex-1">
              <span className="block text-ui-base text-foreground">{option.title}</span>
              {option.lines.map((line) => (
                <span key={line} className="mt-0.5 block text-ui-sm text-foreground-subtle">
                  {line}
                </span>
              ))}
            </span>
          </label>
        ))}
      </RadioGroup>
      {others}
    </>
  );
}

function useRemovalPreview(
  sourceId: string | null,
  accountId: string,
): {
  preview: ConnectorRemovalPreview | null;
  issue: ConnectorIssueCode | null;
  reload(): void;
} {
  const { service } = useConnections();
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<ConnectorRemovalPreview | null>(null);
  const [issue, setIssue] = useState<ConnectorIssueCode | null>(null);
  useEffect(() => {
    let active = true;
    setPreview(null);
    setIssue(null);
    service.previewRemoval(sourceId ? { sourceId } : { accountId }).then(
      (value) => {
        if (active) setPreview(value);
      },
      (error: unknown) => {
        if (active) setIssue(reportConnectorFailure("preview-removal", error));
      },
    );
    return () => {
      active = false;
    };
  }, [accountId, attempt, service, sourceId]);
  return { preview, issue, reload: useCallback(() => setAttempt((value) => value + 1), []) };
}
