import { Button } from "@/components/ui/button.js";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections } from "../connectionsController.js";
import { DialogScroll } from "../DialogScroll.js";
import { PluginReview } from "./PluginReview.js";
import { usePluginDecision, type PluginReviewStep } from "./usePluginDecision.js";
import { usePluginText, usePluginView } from "./usePluginView.js";

/** 看清楚再决定允许不允许；已经允许的可以看权限、收回。关掉窗口不等于不允许。 */
export function PluginReviewDialog({ dialog }: { dialog: PluginReviewStep }) {
  const { intl } = useMcodeIntl();
  const text = usePluginText();
  const { overview, close } = useConnections();
  const { pending, decide } = usePluginDecision(dialog);
  const { entry, replaced } = dialog;
  const view = usePluginView(entry);
  const allowed = entry.state === "allowed";
  const used = overview.accounts.some((account) => account.connectorId === entry.id);
  const titleId = allowed
    ? "review.allowedTitle"
    : entry.state === "changed"
      ? "review.changedTitle"
      : "review.title";

  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8 wrap-anywhere">
          {text(titleId, { name: view.name })}
        </DialogTitle>
        <DialogDescription>{text("review.protection")}</DialogDescription>
      </DialogHeader>
      {replaced ? (
        <PanelNotice tone="warning" role="alert">
          {text("review.replaced")}
        </PanelNotice>
      ) : null}
      <DialogScroll>
        <PluginReview view={view} />
        {allowed ? (
          <p className="text-ui-sm text-foreground">
            {text(used ? "revoke.used" : "revoke.unused")}
          </p>
        ) : null}
      </DialogScroll>
      <DialogFooter className="flex-row flex-wrap items-center justify-end">
        {allowed ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={pending}
              onClick={() => void decide(false)}
            >
              {text("revoke.confirm")}
            </Button>
            <Button type="button" size="lg" onClick={close}>
              {intl.formatMessage({ id: "common.close" })}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={pending}
              // 已经是不允许了，不用再告诉服务一次。
              onClick={() => (entry.state === "declined" ? close() : void decide(false))}
            >
              {text("decide.decline")}
            </Button>
            <Button type="button" size="lg" disabled={pending} onClick={() => void decide(true)}>
              {text("decide.allow")}
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}
