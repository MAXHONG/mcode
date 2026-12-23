import { useRef } from "react";
import { TID_CONNECTIONS_DIALOG } from "@mcode/shared/test-ids";
import { Dialog, DialogContent } from "@/components/ui/dialog.js";
import { ConnectDialog } from "./ConnectDialog.js";
import { useConnections, type ConnectionsDialog } from "./connectionsController.js";
import { focusDialogScroll } from "./DialogScroll.js";
import { ExcludedDialog } from "./ExcludedDialog.js";
import { LoginDialog } from "./LoginDialog.js";
import { RemovalDialog } from "./RemovalDialog.js";
import { SourcePicker } from "./SourcePicker.js";
import { SyncSettingsDialog } from "./SyncSettingsDialog.js";

/** 几步共用一个弹窗外壳，从说明到登录再到选择知识库时不会一关一开。 */
export function ConnectionsDialogs() {
  const { overview, dialog, close, returnDialogFocus, dismissLogin } = useConnections();
  // 关闭动画期间 dialog 已经是 null，内容沿用上一次的，避免闪一下。
  const shown = useRef(dialog);
  if (dialog) shown.current = dialog;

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
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg"
        data-testid={TID_CONNECTIONS_DIALOG}
        data-kind={shown.current?.kind}
        onOpenAutoFocus={(event) => {
          // 说明卡里第一个能操作的是一项授权，常在一屏以外：用户按空格想往下翻，却悄悄取消了它。
          if (dialog?.kind === "connect" && focusDialogScroll(event.currentTarget))
            event.preventDefault();
        }}
        onCloseAutoFocus={returnDialogFocus}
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
          outcome={dialog.outcome}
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
  }
}
