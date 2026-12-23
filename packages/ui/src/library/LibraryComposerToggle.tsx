import { LibraryIcon, XIcon } from "lucide-react";
import { TID_LIBRARY_COMPOSER_TOGGLE } from "@mcode/shared/test-ids";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { LibraryComposerToggleProps } from "./contract.js";

/** 新任务输入框里的“公司资料”小标签，尺寸和收起规则与计划模式标签一致。 */
export function LibraryComposerToggle({
  active,
  disabled = false,
  onChange,
}: LibraryComposerToggleProps) {
  const { intl } = useMcodeIntl();
  const label = intl.formatMessage({ id: "library.toggle.label" });
  const hint = intl.formatMessage({ id: active ? "library.toggle.off" : "library.toggle.on" });
  return (
    <ControlHintTooltip title={hint}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        aria-pressed={active}
        aria-label={label}
        data-composer-collapse-priority="2"
        data-testid={TID_LIBRARY_COMPOSER_TOGGLE}
        onClick={() => onChange(!active)}
        className={cn(
          "group/library-toggle h-7 gap-1 rounded-lg px-2 text-ui-base text-foreground-subtle data-[composer-compact=true]:w-7 data-[composer-compact=true]:px-0",
          active && "bg-selected text-foreground",
        )}
      >
        <LibraryIcon
          className={cn(
            "size-4",
            active && "group-hover/library-toggle:hidden group-focus-visible/library-toggle:hidden",
          )}
          aria-hidden="true"
        />
        {active ? (
          <XIcon
            className="hidden size-4 group-hover/library-toggle:block group-focus-visible/library-toggle:block"
            aria-hidden="true"
          />
        ) : null}
        <span className="inline group-data-[composer-compact=true]/library-toggle:hidden">
          {label}
        </span>
      </Button>
    </ControlHintTooltip>
  );
}
