import { useId } from "react";
import type { ConnectorReadPolicy } from "@mcode/shared";
import { TID_CONNECTIONS_PICKER_POLICY, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useLibraryReader } from "./useLibraryReader.js";

/** 自动整理会把正文发给模型，因此在选择时就写明发给谁、每天多少。 */
export function ReadPolicyChoice({
  value,
  disabled,
  onChange,
  chosen,
  onChooseModel,
}: {
  value: ConnectorReadPolicy;
  disabled: boolean;
  onChange(value: ConnectorReadPolicy): void;
  /** 已经勾选了来源：去选模型之前会先开始同步，按钮上要写明。 */
  chosen: boolean;
  /** 去资料库选模型；没有打开工作区时去不了，为 null。 */
  onChooseModel: (() => void) | null;
}) {
  const { intl } = useMcodeIntl();
  const reader = useLibraryReader();
  const id = useId();
  const text = (key: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.${key}` }, values);
  const description = {
    auto:
      reader.state === "selected"
        ? text("policy.autoWithModel", { model: reader.modelId })
        : text("policy.autoDescription"),
    listed: text("policy.listedDescription"),
  };

  return (
    <div className="flex flex-col gap-2">
      <h4 id={id} className="text-ui-base font-medium text-foreground">
        {text("policy.label")}
      </h4>
      <RadioGroup
        aria-labelledby={id}
        value={value}
        disabled={disabled}
        onValueChange={(next) => onChange(next as ConnectorReadPolicy)}
        className="gap-0 divide-y divide-border overflow-hidden rounded-xl border border-border"
      >
        {(["auto", "listed"] as const).map((policy) => (
          <label
            key={policy}
            htmlFor={`${id}-${policy}`}
            className="flex items-start gap-3 px-3 py-2.5"
          >
            <RadioGroupItem
              id={`${id}-${policy}`}
              value={policy}
              className="mt-0.5 shrink-0"
              data-testid={testId(TID_CONNECTIONS_PICKER_POLICY, policy)}
            />
            <span className="min-w-0 flex-1">
              <span className="block text-ui-base text-foreground">{text(`policy.${policy}`)}</span>
              <span className="mt-0.5 block text-ui-sm text-foreground-subtle">
                {description[policy]}
              </span>
            </span>
          </label>
        ))}
      </RadioGroup>
      {reader.state === "none" && value === "auto" ? (
        <PanelNotice
          tone="warning"
          action={
            onChooseModel ? (
              <Button type="button" variant="outline" disabled={disabled} onClick={onChooseModel}>
                {text(chosen ? "policy.syncAndChooseModel" : "policy.chooseModel")}
              </Button>
            ) : null
          }
        >
          {text("policy.noModel")}
        </PanelNotice>
      ) : null}
    </div>
  );
}
