import { PanelFullViewEnter, PanelFullViewExit } from "@/components/icons/windowIcons.js";
import { TID_SIDE_PANE_FULL_VIEW_TOGGLE } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

/** Side Pane 右上角「进入 / 退出完整视图」按钮（spec：docs/ui/side-pane-full-view.md）。 */
export function SidePaneFullViewToggleButton({
  active,
  onToggle,
  shortcutLabel,
  exitLabel,
}: {
  active: boolean;
  onToggle: () => void;
  shortcutLabel?: string;
  /** 工作台里叫“退出放大”，和进入时的“放大编辑”对得上。 */
  exitLabel?: string;
}) {
  const { intl } = useMcodeIntl();
  const label =
    active && exitLabel
      ? exitLabel
      : intl.formatMessage({
          id: active ? "sidePane.fullView.exit" : "sidePane.fullView.enter",
        });
  const Icon = active ? PanelFullViewExit : PanelFullViewEnter;
  return (
    <ControlHintTooltip title={label} side="bottom" align="end" shortcut={shortcutLabel}>
      <Button
        type="button"
        variant="ghost"
        size={active ? "default" : "icon-md"}
        data-testid={TID_SIDE_PANE_FULL_VIEW_TOGGLE}
        data-active={active ? "true" : "false"}
        aria-label={label}
        aria-pressed={active}
        className={cn(
          "rounded-lg text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]",
          active && "!bg-selected",
        )}
        onClick={onToggle}
      >
        <Icon className="size-4" />
        {active ? <span>{label}</span> : null}
      </Button>
    </ControlHintTooltip>
  );
}
