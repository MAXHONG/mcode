import { connectorErrorCode, type ConnectorPluginEntry } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections, usePending, type ConnectionsDialog } from "../connectionsController.js";
import { useConnectorErrorToast } from "../connectorErrors.js";
import { useConnectorPlugins } from "./connectorPluginsStore.js";
import { canReview } from "./pluginConnectorView.js";

export type PluginReviewStep = Extract<ConnectionsDialog, { kind: "plugin-review" }>;

/**
 * 弹窗显示的是打开那一刻的内容，决定时带上它的 digest：用户没看过的内容不会被允许。
 * 允许之后还没有账号的，接着显示登录前的说明。
 */
export function usePluginDecision(dialog: PluginReviewStep): {
  pending: boolean;
  decide(allow: boolean): Promise<void>;
} {
  const { intl } = useMcodeIntl();
  const showError = useConnectorErrorToast();
  const { overview, refresh, replace } = useConnections();
  const { source } = useConnectorPlugins();
  const [pending, track] = usePending();
  const { entry } = dialog;

  const showLatest = async () => {
    if (!source) return;
    let latest: ConnectorPluginEntry | undefined;
    try {
      const plugins = await source.service.listPlugins();
      source.store.accept(plugins);
      latest = plugins.find((plugin) => plugin.id === entry.id);
    } catch (error) {
      showError("list-plugins", error);
      return;
    }
    if (latest && canReview(latest)) {
      replace(dialog, { kind: "plugin-review", entry: latest, replaced: true });
      return;
    }
    replace(dialog, null);
    toast(intl.formatMessage({ id: "connections.plugins.review.gone" }), { variant: "warning" });
  };

  const decide = (allow: boolean) =>
    track(async () => {
      if (!source) return;
      try {
        await source.service.decidePlugin({ id: entry.id, digest: entry.digest, allow });
      } catch (error) {
        if (connectorErrorCode(error) === "conflict") await showLatest();
        else showError("decide-plugin", error);
        return;
      }
      const used = overview.accounts.some((account) => account.connectorId === entry.id);
      const connector = allow && !used ? entry.descriptor : null;
      // 先更新下面的页面再关窗口：按钮会换位置，关早了焦点就回到马上要消失的那一个上。
      await Promise.all([source.store.refresh(), refresh()]);
      replace(dialog, connector ? { kind: "connect", connector, account: null } : null);
    });

  return { pending, decide };
}
