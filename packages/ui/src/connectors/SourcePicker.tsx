import { useState } from "react";
import type {
  ConnectorDescriptor,
  ConnectorReadPolicy,
  ConnectorSourceCandidate,
} from "@mcode/shared";
import { TID_CONNECTIONS_PICKER_SUBMIT } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections, usePending } from "./connectionsController.js";
import type { LoginOutcome } from "./connectorGrants.js";
import { ConnectorIcon } from "./ConnectorIcon.js";
import { DialogScroll } from "./DialogScroll.js";
import { LoginOutcomeText } from "./LoginOutcomeText.js";
import { OpenInboxButton } from "./OpenInboxButton.js";
import { ReadPolicyChoice } from "./ReadPolicyChoice.js";
import { SourceCandidateList } from "./SourceCandidateList.js";
import { SourceLinkInput } from "./SourceLinkInput.js";
import { useGrantGap } from "./useGrantGap.js";
import { useSourceCandidates } from "./useSourceCandidates.js";

type ChosenSources = ReadonlyMap<string, ConnectorSourceCandidate>;

/** 选择要同步的知识库、文件夹或文档。 */
export function SourcePicker({
  connector,
  accountId,
  outcome,
}: {
  connector: ConnectorDescriptor;
  accountId: string;
  /** 刚登录完时说明登录结果。 */
  outcome: LoginOutcome | null;
}) {
  const { intl } = useMcodeIntl();
  const { overview, close, run } = useConnections();
  const account = overview.accounts.find(({ id }) => id === accountId) ?? null;
  const grantGap = useGrantGap(connector, account);
  const candidates = useSourceCandidates(accountId);
  const [chosen, setChosen] = useState<ChosenSources>(new Map());
  const [readPolicy, setReadPolicy] = useState<ConnectorReadPolicy>("auto");
  const [pending, track] = usePending();
  const text = (id: string, values?: Record<string, number>) =>
    intl.formatMessage({ id: `connections.${id}` }, values);

  const choose = (candidate: ConnectorSourceCandidate, checked: boolean) =>
    setChosen((previous) => {
      const next = new Map(previous);
      if (checked) next.set(candidate.remoteId, candidate);
      else next.delete(candidate.remoteId);
      return next;
    });

  const submit = async () => {
    const sources = [...chosen.values()].map(({ remoteId, name, url }) => ({
      remoteId,
      name,
      url,
    }));
    const added = await run("add-sources", (service) =>
      service.addSources({ accountId, sources, readPolicy }),
    );
    if (!added) return;
    toast(text("picker.added"), { variant: "success" });
    close();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-8">
          <ConnectorIcon icon={connector.icon} />
          {text("picker.title")}
        </DialogTitle>
        <DialogDescription>{text("picker.description")}</DialogDescription>
      </DialogHeader>
      <DialogScroll>
        {outcome ? (
          <PanelNotice
            tone={
              outcome.missingGrants.length > 0 || outcome.issue || outcome.unverified
                ? "warning"
                : "neutral"
            }
            action={
              outcome.openInbox ? <OpenInboxButton variant="outline" onBeforeOpen={close} /> : null
            }
          >
            {text("login.succeeded")}
            <LoginOutcomeText connector={connector} outcome={outcome} />
          </PanelNotice>
        ) : null}
        <SourceLinkInput
          disabled={pending}
          grantGap={grantGap}
          onResolve={async (url) => {
            const candidate = await candidates.resolveLink(url);
            if (!candidate.added) choose(candidate, true);
            return candidate;
          }}
        />
        <SourceCandidateList
          candidates={candidates}
          grantGap={grantGap}
          chosen={chosen}
          disabled={pending}
          onChoose={choose}
        />
        <ReadPolicyChoice value={readPolicy} disabled={pending} onChange={setReadPolicy} />
      </DialogScroll>
      <DialogFooter className="flex-row flex-wrap items-center justify-end">
        <span className="mr-auto text-ui-sm text-foreground-subtle" aria-live="polite">
          {text("picker.chosen", { count: chosen.size })}
        </span>
        <Button type="button" variant="outline" size="lg" disabled={pending} onClick={close}>
          {outcome ? text("picker.later") : intl.formatMessage({ id: "common.cancel" })}
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={pending || chosen.size === 0}
          data-testid={TID_CONNECTIONS_PICKER_SUBMIT}
          onClick={() => void track(submit)}
        >
          {text("picker.submit")}
        </Button>
      </DialogFooter>
    </>
  );
}
