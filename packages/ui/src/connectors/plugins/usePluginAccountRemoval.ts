import { useCallback, useEffect, useMemo, useState } from "react";
import {
  connectorErrorCode,
  type ConnectorAccount,
  type ConnectorDocumentDisposal,
  type ConnectorIssueCode,
  type ConnectorRemovalPreview,
} from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { connectorIssueText, reportConnectorFailure } from "../connectorErrors.js";
import { useConnectorsOverview } from "../connectorsOverviewStore.js";
import { useConnectorServices } from "../useConnectorServices.js";

const NO_ACCOUNTS: readonly ConnectorAccount[] = [];

export interface PluginAccountRemoval {
  /** 读不到账号时为 null，例如手机远控；这时只说明卸载会怎样。 */
  accounts: readonly ConnectorAccount[] | null;
  /** 各账号合计；没有账号或还没统计出来时为 null。 */
  preview: ConnectorRemovalPreview | null;
  issue: ConnectorIssueCode | null;
  retry(): void;
  documents: ConnectorDocumentDisposal;
  chooseDocuments(value: ConnectorDocumentDisposal): void;
  /** 收过消息的账号移除时，收件箱里的内容也会删除。 */
  hasMessages: boolean;
  removing: boolean;
  /** 影响多少文档还没显示出来时不能确认。 */
  ready: boolean;
  /** 移除全部账号。有一个没移除成就停下、提示原因并返回 false。 */
  removeAll(): Promise<boolean>;
}

/**
 * 卸载插件之前先移除用它登录的账号：插件还在，才能请平台撤销授权；文档删不删由用户在这里决定。
 * pluginId 为 null 表示确认窗口没有打开。
 */
export function usePluginAccountRemoval(pluginId: string | null): PluginAccountRemoval {
  const { intl } = useMcodeIntl();
  const { connectors: service } = useConnectorServices();
  const { state, refresh } = useConnectorsOverview();
  const [documents, chooseDocuments] = useState<ConnectorDocumentDisposal>("keep");
  // 移除之后账号就从概况里消失了，窗口还开着时继续显示打开那一刻的。
  const [removing, setRemoving] = useState<readonly ConnectorAccount[] | null>(null);
  useEffect(() => {
    chooseDocuments("keep");
    setRemoving(null);
  }, [pluginId]);

  const { overview } = state;
  const live = useMemo(
    () =>
      pluginId && overview
        ? overview.accounts.filter(({ connectorId }) => connectorId.startsWith(`${pluginId}/`))
        : NO_ACCOUNTS,
    [overview, pluginId],
  );
  const accounts = removing ?? live;
  const ids = accounts.map(({ id }) => id).join("\n");
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<ConnectorRemovalPreview | null>(null);
  const [issue, setIssue] = useState<ConnectorIssueCode | null>(null);
  useEffect(() => {
    let active = true;
    setPreview(null);
    setIssue(null);
    if (!ids || !service) return;
    Promise.all(ids.split("\n").map((accountId) => service.previewRemoval({ accountId }))).then(
      (previews) => {
        if (active) setPreview(sumOf(previews));
      },
      (error: unknown) => {
        if (active) setIssue(reportConnectorFailure("preview-removal", error));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, ids, service]);

  const removeAll = async () => {
    if (!service || accounts.length === 0) return true;
    setRemoving(accounts);
    for (const account of accounts) {
      try {
        await service.editAccount({ kind: "remove", accountId: account.id, documents });
      } catch (error) {
        const code = connectorErrorCode(error);
        // 登录信息读不出来时，账号其实已经移除，只是没法请平台撤销；别的窗口也可能刚移除过。
        if (code === "credential-unavailable" || code === "not-found") continue;
        const reason = connectorIssueText(intl, reportConnectorFailure("remove-account", error));
        toast(intl.formatMessage({ id: "connections.plugins.uninstall.failed" }, { reason }), {
          variant: "warning",
        });
        await refresh();
        setRemoving(null);
        return false;
      }
    }
    void refresh();
    return true;
  };

  const known = state.status === "ready" || state.status === "loading";
  return {
    accounts: known ? accounts : null,
    preview,
    issue,
    retry: useCallback(() => setAttempt((value) => value + 1), []),
    documents,
    chooseDocuments,
    hasMessages: accounts.some(({ messages }) => messages !== null),
    removing: removing !== null,
    ready: state.status !== "loading" && (accounts.length === 0 || preview !== null),
    removeAll,
  };
}

function sumOf(previews: readonly ConnectorRemovalPreview[]): ConnectorRemovalPreview {
  const sum = (key: keyof ConnectorRemovalPreview) =>
    previews.reduce((total, preview) => total + preview[key], 0);
  return {
    removable: sum("removable"),
    userEdited: sum("userEdited"),
    inOtherSources: sum("inOtherSources"),
  };
}
