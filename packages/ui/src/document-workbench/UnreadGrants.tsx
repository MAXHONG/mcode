import type { AssistantDocument } from "@mcode/shared";
import { TID_ASSISTANT_GRANT } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useUngranted, type Ungranted } from "./useUngranted.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 回答下面：有几篇还没有授权所以没读，点一下只补那一项，好了自动接着读。 */
export function UnreadGrants({
  documents,
  disabled,
  onGrant,
}: {
  documents: readonly AssistantDocument[];
  disabled: boolean;
  onGrant(ungranted: Ungranted): void;
}) {
  const { text } = useWorkbenchText();
  const ungranted = useUngranted()(documents);
  if (ungranted.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {ungranted.map((item) => (
        <Button
          key={item.key}
          type="button"
          variant="outline"
          className="h-auto min-h-7 max-w-full text-left whitespace-normal"
          disabled={disabled}
          data-testid={TID_ASSISTANT_GRANT}
          onClick={() => onGrant(item)}
        >
          {item.label}
        </Button>
      ))}
      {ungranted.some(({ isHeld }) => !isHeld) ? (
        <p className="text-ui-sm text-foreground-subtle">{text("grant.readHint")}</p>
      ) : null}
    </div>
  );
}
