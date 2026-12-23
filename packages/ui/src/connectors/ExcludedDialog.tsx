import { useCallback, useEffect, useId, useState } from "react";
import type { ConnectorExcludedDocument, ConnectorIssueCode } from "@mcode/shared";
import { TID_CONNECTIONS_EXCLUDED_RESTORE } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Spinner } from "@/components/ui/spinner.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections, usePending } from "./connectionsController.js";
import { connectorIssueText, reportConnectorFailure } from "./connectorErrors.js";
import { DialogScroll } from "./DialogScroll.js";

/** 用户从资料库移除过、不再同步回来的在线文档，可以在这里恢复。 */
export function ExcludedDialog({ accountId }: { accountId: string }) {
  const { intl } = useMcodeIntl();
  const { service, close, run } = useConnections();
  const [pending, track] = usePending();
  const [documents, setDocuments] = useState<ConnectorExcludedDocument[] | null>(null);
  const [issue, setIssue] = useState<ConnectorIssueCode | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const id = useId();
  const text = (key: string, values?: Record<string, number>) =>
    intl.formatMessage({ id: `connections.excluded.${key}` }, values);

  const load = useCallback(async () => {
    setIssue(null);
    try {
      setDocuments(await service.listExcluded({ accountId }));
    } catch (error) {
      setIssue(reportConnectorFailure("list-excluded", error));
    }
  }, [accountId, service]);
  useEffect(() => void load(), [load]);

  const toggle = (remoteId: string, checked: boolean) =>
    setChosen((previous) => {
      const next = new Set(previous);
      if (checked) next.add(remoteId);
      else next.delete(remoteId);
      return next;
    });
  const restore = async () => {
    const restored = await run("restore-documents", (connectors) =>
      connectors.editAccount({ kind: "restore-documents", accountId, remoteIds: [...chosen] }),
    );
    if (!restored) return;
    toast(text("restored"), { variant: "success" });
    close();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8">{text("title")}</DialogTitle>
        <DialogDescription>{text("description")}</DialogDescription>
      </DialogHeader>
      <DialogScroll>
        {issue ? (
          <PanelNotice
            tone="danger"
            role="alert"
            action={
              <Button type="button" variant="outline" onClick={() => void load()}>
                {intl.formatMessage({ id: "common.retry" })}
              </Button>
            }
          >
            {connectorIssueText(intl, issue)}
          </PanelNotice>
        ) : documents === null ? (
          <div className="flex items-center gap-2 py-4 text-foreground-subtle">
            <Spinner />
            {intl.formatMessage({ id: "common.loading" })}
          </div>
        ) : documents.length === 0 ? (
          <p className="py-4 text-foreground-subtle">{text("empty")}</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
            {documents.map((document) => (
              <li key={document.remoteId} className="hover:bg-hover">
                <label
                  htmlFor={`${id}-${document.remoteId}`}
                  className="flex items-start gap-3 px-3 py-2"
                >
                  <Checkbox
                    id={`${id}-${document.remoteId}`}
                    className="mt-0.5"
                    checked={chosen.has(document.remoteId)}
                    disabled={pending}
                    onCheckedChange={(value) => toggle(document.remoteId, value === true)}
                  />
                  <span className="min-w-0 flex-1 break-words text-ui-base text-foreground">
                    {document.title}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </DialogScroll>
      <DialogFooter>
        <Button type="button" variant="outline" size="lg" disabled={pending} onClick={close}>
          {intl.formatMessage({ id: "common.close" })}
        </Button>
        {documents && documents.length > 0 ? (
          <Button
            type="button"
            size="lg"
            disabled={pending || chosen.size === 0}
            data-testid={TID_CONNECTIONS_EXCLUDED_RESTORE}
            onClick={() => void track(restore)}
          >
            {text("restore", { count: chosen.size })}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
