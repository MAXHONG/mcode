import { useId } from "react";
import type { ConnectorDocumentDisposal, ConnectorRemovalPreview } from "@mcode/shared";
import { TID_CONNECTIONS_REMOVAL_CHOICE, testId } from "@mcode/shared/test-ids";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnectorFormats } from "./connectorText.js";

/** 已经登记的文档删除还是保留，写清各会影响多少篇。没有文档时只说明一句。 */
export function DisposalChoice({
  preview,
  value,
  disabled,
  onChange,
}: {
  preview: ConnectorRemovalPreview;
  value: ConnectorDocumentDisposal;
  disabled: boolean;
  onChange(value: ConnectorDocumentDisposal): void;
}) {
  const { intl } = useMcodeIntl();
  const formats = useConnectorFormats();
  const id = useId();
  const { removable, userEdited, inOtherSources } = preview;
  const text = (key: string, count = 0) =>
    intl.formatMessage({ id: `connections.removal.${key}` }, { count: formats.count(count) });
  const others =
    inOtherSources > 0 ? (
      <p className="text-ui-sm text-foreground-subtle">{text("inOtherSources", inOtherSources)}</p>
    ) : null;

  if (removable + userEdited === 0) {
    return (
      <>
        <p className="text-foreground-subtle">{text("nothing")}</p>
        {others}
      </>
    );
  }
  const options = [
    {
      value: "remove",
      title: text("remove"),
      lines: [
        text("removeCount", removable),
        ...(userEdited > 0 ? [text("keepEdited", userEdited)] : []),
      ],
    },
    { value: "keep", title: text("keep"), lines: [text("keepCount", removable + userEdited)] },
  ] as const;

  return (
    <>
      <RadioGroup
        aria-label={text("choice")}
        value={value}
        disabled={disabled}
        onValueChange={(next) => onChange(next as ConnectorDocumentDisposal)}
        className="gap-0 divide-y divide-border overflow-hidden rounded-xl border border-border"
      >
        {options.map((option) => (
          <label
            key={option.value}
            htmlFor={`${id}-${option.value}`}
            className="flex items-start gap-3 px-3 py-2.5"
          >
            <RadioGroupItem
              id={`${id}-${option.value}`}
              value={option.value}
              className="mt-0.5 shrink-0"
              data-testid={testId(TID_CONNECTIONS_REMOVAL_CHOICE, option.value)}
            />
            <span className="min-w-0 flex-1">
              <span className="block text-ui-base text-foreground">{option.title}</span>
              {option.lines.map((line) => (
                <span key={line} className="mt-0.5 block text-ui-sm text-foreground-subtle">
                  {line}
                </span>
              ))}
            </span>
          </label>
        ))}
      </RadioGroup>
      {others}
    </>
  );
}
