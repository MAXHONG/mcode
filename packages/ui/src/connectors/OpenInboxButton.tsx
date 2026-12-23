import type { ComponentProps } from "react";
import { InboxIcon } from "lucide-react";
import { TID_CONNECTIONS_OPEN_INBOX } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections } from "./connectionsController.js";

/** 没有打开工作区时去不了收件箱，不显示。 */
export function OpenInboxButton({
  onBeforeOpen,
  ...props
}: Pick<ComponentProps<typeof Button>, "variant" | "size"> & {
  /** 离开设置之前要收起的提示。 */
  onBeforeOpen?: () => void;
}) {
  const { intl } = useMcodeIntl();
  const { onOpenInbox } = useConnections();
  if (!onOpenInbox) return null;
  return (
    <Button
      type="button"
      data-testid={TID_CONNECTIONS_OPEN_INBOX}
      onClick={() => {
        onBeforeOpen?.();
        onOpenInbox();
      }}
      {...props}
    >
      <InboxIcon data-icon="inline-start" aria-hidden="true" />
      {intl.formatMessage({ id: "connections.messages.openInbox" })}
    </Button>
  );
}
