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
import { useConnections, usePending, type SourcesPurpose } from "./connectionsController.js";
import { ConnectorIcon } from "./ConnectorIcon.js";
import { DialogScroll } from "./DialogScroll.js";
import { ReadPolicyChoice } from "./ReadPolicyChoice.js";
import { SourceCandidateList } from "./SourceCandidateList.js";
import { SourceLinkInput } from "./SourceLinkInput.js";
import { useGrantGap } from "./useGrantGap.js";
import { useSourceCandidates } from "./useSourceCandidates.js";

type ChosenSources = ReadonlyMap<string, ConnectorSourceCandidate>;

/** 选择要同步的知识库、文件夹或文档。改自动选好的（change）时，正在同步的也能取消；其他入口只能加。 */
export function SourcePicker({
  connector,
  accountId,
  purpose,
}: {
  connector: ConnectorDescriptor;
  accountId: string;
  purpose: SourcesPurpose;
}) {
  const { intl } = useMcodeIntl();
  const { overview, close, run, onOpenLibrary } = useConnections();
  const account = overview.accounts.find(({ id }) => id === accountId) ?? null;
  const grantGap = useGrantGap(connector, account);
  const candidates = useSourceCandidates(accountId);
  const [chosen, setChosen] = useState<ChosenSources>(new Map());
  const [stopped, setStopped] = useState<ReadonlySet<string>>(new Set());
  const [readPolicy, setReadPolicy] = useState<ConnectorReadPolicy>("auto");
  const [pending, track] = usePending();
  const text = (id: string, values?: Record<string, number>) =>
    intl.formatMessage({ id: `connections.${id}` }, values);

  const changing = purpose === "change";
  const removals = candidates.items.flatMap(({ added, sourceId, remoteId }) =>
    added && sourceId && stopped.has(remoteId) ? [sourceId] : [],
  );

  const choose = (candidate: ConnectorSourceCandidate, checked: boolean) => {
    const { remoteId } = candidate;
    if (candidate.added) {
      setStopped((previous) => {
        const next = new Set(previous);
        if (checked) next.delete(remoteId);
        else next.add(remoteId);
        return next;
      });
      return;
    }
    setChosen((previous) => {
      const next = new Map(previous);
      if (checked) next.set(remoteId, candidate);
      else next.delete(remoteId);
      return next;
    });
  };

  const submit = async (): Promise<boolean> => {
    const sources = [...chosen.values()].map(({ remoteId, name, url }) => ({
      remoteId,
      name,
      url,
    }));
    const saved = await run(changing ? "change-sources" : "add-sources", async (service) => {
      for (const sourceId of removals)
        await service.editSource({ kind: "remove", sourceId, documents: "remove" });
      if (sources.length > 0) await service.addSources({ accountId, sources, readPolicy });
    });
    if (!saved) {
      // 可能已经停掉了几个：重新读一遍，列表不能还显示它们在同步。
      if (removals.length > 0) candidates.reload();
      return false;
    }
    toast(text(changing ? "picker.changed" : "picker.added"), { variant: "success" });
    close();
    return true;
  };

  // 离开这个窗口，勾选就没有了，所以先提交；没有提交成功时留在这里。
  const chooseModel = async () => {
    if (chosen.size === 0 || (await submit())) onOpenLibrary?.();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-8">
          <ConnectorIcon icon={connector.icon} />
          {text(changing ? "picker.changeTitle" : "picker.title")}
        </DialogTitle>
        <DialogDescription>
          {text(changing ? "picker.changeDescription" : "picker.description")}
        </DialogDescription>
      </DialogHeader>
      <DialogScroll>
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
          isChecked={({ added, remoteId }) =>
            added ? !stopped.has(remoteId) : chosen.has(remoteId)
          }
          canStop={changing}
          disabled={pending}
          onChoose={choose}
        />
        {/* 自动选好的都是自动整理；只想登记标题的，在账号里逐个改。 */}
        {changing ? null : (
          <ReadPolicyChoice
            value={readPolicy}
            disabled={pending}
            onChange={setReadPolicy}
            chosen={chosen.size > 0}
            onChooseModel={onOpenLibrary ? () => void track(chooseModel) : null}
          />
        )}
      </DialogScroll>
      <DialogFooter className="flex-row flex-wrap items-center justify-end">
        <span className="mr-auto text-ui-sm text-foreground-subtle" aria-live="polite">
          {text("picker.chosen", {
            count: chosen.size + (changing ? (account?.sources.length ?? 0) - removals.length : 0),
          })}
        </span>
        <Button type="button" variant="outline" size="lg" disabled={pending} onClick={close}>
          {purpose === "first" ? text("picker.later") : intl.formatMessage({ id: "common.cancel" })}
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={pending || chosen.size + removals.length === 0}
          data-testid={TID_CONNECTIONS_PICKER_SUBMIT}
          onClick={() => void track(submit)}
        >
          {changing ? intl.formatMessage({ id: "common.save" }) : text("picker.submit")}
        </Button>
      </DialogFooter>
    </>
  );
}
