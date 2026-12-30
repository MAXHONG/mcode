import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { PluginAccountRemovalNote, usePluginAccountRemoval } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { isConnectorPluginItem, type StorePluginItem } from "@/settings/pluginStoreListing.js";

// 卸载是破坏性的彻底清除（缓存 + data 目录 + config 残留），UI 各入口共用同一个确认弹窗，
// 文案与行为保持一致，避免「已安装」与「市场」两个面板各写一份。
export function PluginUninstallConfirmDialog({
  open,
  pluginName,
  localItem,
  pending,
  onCancel,
  onConfirm,
  onClosed,
}: {
  open: boolean;
  pluginName: string;
  /** 要卸载的是本机的插件时传入；里面有连接器的，要先移除用它登录的账号。 */
  localItem: StorePluginItem | undefined;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  /** 窗口已经关掉，把焦点放回页面上。 */
  onClosed: () => void;
}) {
  const { intl } = useMcodeIntl();
  const hasConnector = localItem !== undefined && isConnectorPluginItem(localItem);
  const removal = usePluginAccountRemoval(open && hasConnector ? localItem.id : null);
  const busy = pending || removal.removing;
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <AlertDialogContent data-testid="plugin-store-uninstall-dialog" onCloseAutoFocus={onClosed}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {intl.formatMessage(
              { id: "settings.plugins.uninstall.confirmTitle" },
              { name: pluginName },
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {intl.formatMessage({ id: "settings.plugins.uninstall.confirmDescription" })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {hasConnector ? <PluginAccountRemovalNote removal={removal} /> : null}
        <AlertDialogFooter>
          <AlertDialogCancel
            type="button"
            size="sm"
            data-testid="plugin-store-uninstall-cancel"
            disabled={busy}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </AlertDialogCancel>
          <AlertDialogAction
            type="button"
            data-testid="plugin-store-uninstall-confirm"
            variant="destructive"
            size="sm"
            disabled={busy || !removal.ready}
            onClick={(event) => {
              // 阻止 Radix 默认在点击 action 后关闭弹窗；卸载是异步操作，等结果再由父组件收起。
              event.preventDefault();
              void removal.removeAll().then((removed) => {
                if (removed) onConfirm();
              });
            }}
          >
            {intl.formatMessage({ id: "settings.plugins.uninstall.confirm" })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
