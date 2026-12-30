import { useRef } from "react";
import { TID_CONNECTIONS_DIALOG } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Dialog, DialogContent } from "@/components/ui/dialog.js";
import { ConnectDialog } from "./ConnectDialog.js";
import { useConnections, type ConnectionsDialog } from "./connectionsController.js";
import { focusDialogScroll } from "./DialogScroll.js";
import { ExcludedDialog } from "./ExcludedDialog.js";
import { LoginDialog } from "./LoginDialog.js";
import { showsOfficialPage } from "./LoginOfficialPage.js";
import { PluginReviewDialog } from "./plugins/PluginReviewDialog.js";
import { RemovalDialog } from "./RemovalDialog.js";
import { SourcePicker } from "./SourcePicker.js";
import { SyncSettingsDialog } from "./SyncSettingsDialog.js";

/** 几步共用一个弹窗外壳，从说明到登录再到选择知识库时不会一关一开。 */
export function ConnectionsDialogs() {
  const { overview, dialog, close, returnDialogFocus, dismissLogin } = useConnections();
  // 关闭动画期间 dialog 已经是 null，内容沿用上一次的，避免闪一下。
  const shown = useRef(dialog);
  if (dialog) shown.current = dialog;
  const content = useRef<HTMLDivElement>(null);

  const closeByUser = () => {
    close();
    // 关掉窗口不等于取消登录；已经有结果的才一起收起。
    if (dialog?.kind !== "login") return;
    const login = overview.logins.find((item) => item.id === dialog.login.id);
    if (login?.step.kind === "succeeded" || login?.step.kind === "failed") {
      void dismissLogin(login.id);
    }
  };

  return (
    <Dialog open={dialog !== null} onOpenChange={(open) => !open && closeByUser()}>
      <DialogContent
        ref={content}
        className={cn(
          "flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg",
          // 直接显示官方页面时要更大：页面区约 734×480 以上二维码才完整；又窄又高时平台会换成手机页面。
          // 放大只加高：再宽的话，平台会换成四周留白的版面，二维码反而更靠下。
          "has-data-login-size:h-216 has-data-login-size:max-h-[calc(100dvh-1rem)] sm:has-data-login-size:max-w-[min(48rem,calc(100%-2rem))]",
          "has-data-[login-size=full]:h-dvh has-data-[login-size=full]:gap-2 has-data-[login-size=full]:py-3",
        )}
        data-testid={TID_CONNECTIONS_DIALOG}
        data-kind={shown.current?.kind}
        onOpenAutoFocus={(event) => {
          // 说明卡里第一个能操作的是一项授权，常在一屏以外：用户按空格想往下翻，却悄悄取消了它。
          // 插件的说明同样要先看再决定，焦点不能一上来就在“允许”上。
          const reading = dialog?.kind === "connect" || dialog?.kind === "plugin-review";
          if (reading && focusDialogScroll(event.currentTarget)) event.preventDefault();
          // 登录窗口里第一个能操作的是“详细说明”或刷新：先停在窗口上，读屏软件从这一步的标题念起。
          if (dialog?.kind === "login") {
            event.preventDefault();
            content.current?.focus();
          }
        }}
        onCloseAutoFocus={() => returnDialogFocus(shown.current)}
        onPointerDownOutside={(event) => {
          // 点偏了就关掉的话，刚扫的码、填到一半的密码都要重来。
          if (showsOfficialPage(content.current)) event.preventDefault();
        }}
      >
        {shown.current ? <DialogBody dialog={shown.current} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function DialogBody({ dialog }: { dialog: ConnectionsDialog }) {
  switch (dialog.kind) {
    case "connect":
      return (
        <ConnectDialog
          connector={dialog.connector}
          account={dialog.account}
          features={dialog.features ?? []}
        />
      );
    case "login":
      return (
        <LoginDialog
          key={dialog.login.id}
          connector={dialog.connector}
          initialLogin={dialog.login}
        />
      );
    case "sources":
      return (
        <SourcePicker
          connector={dialog.connector}
          accountId={dialog.accountId}
          purpose={dialog.purpose}
        />
      );
    case "stop-source":
      return <RemovalDialog account={dialog.account} source={dialog.source} />;
    case "remove-account":
      return <RemovalDialog account={dialog.account} source={null} />;
    case "sync-settings":
      return <SyncSettingsDialog account={dialog.account} />;
    case "excluded":
      return <ExcludedDialog accountId={dialog.accountId} />;
    case "plugin-review":
      return <PluginReviewDialog key={dialog.entry.digest} dialog={dialog} />;
  }
}
