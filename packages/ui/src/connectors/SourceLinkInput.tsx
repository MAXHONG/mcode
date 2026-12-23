import { useId, useState, type FormEvent } from "react";
import type { ConnectorSourceCandidate } from "@mcode/shared";
import {
  TID_CONNECTIONS_PICKER_LINK,
  TID_CONNECTIONS_PICKER_LINK_ADD,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { connectorIssueText, reportConnectorFailure } from "./connectorErrors.js";

/** 粘贴链接来添加列表里找不到的知识库、文件夹或文档。 */
export function SourceLinkInput({
  disabled,
  onResolve,
}: {
  disabled: boolean;
  onResolve(url: string): Promise<ConnectorSourceCandidate>;
}) {
  const { intl } = useMcodeIntl();
  const id = useId();
  const [url, setUrl] = useState("");
  const [resolving, setResolving] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const text = (key: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.picker.${key}` }, values);

  const resolve = async (event: FormEvent) => {
    event.preventDefault();
    const link = url.trim();
    if (!link || resolving) return;
    setResolving(true);
    setMessage(null);
    try {
      const candidate = await onResolve(link);
      setUrl("");
      setMessage({
        text: text(candidate.added ? "linkAlreadyAdded" : "linkFound", { name: candidate.name }),
        failed: false,
      });
    } catch (error) {
      setMessage({
        text: connectorIssueText(intl, reportConnectorFailure("resolve-link", error)),
        failed: true,
      });
    } finally {
      setResolving(false);
    }
  };

  return (
    <form className="flex flex-col gap-1.5" onSubmit={(event) => void resolve(event)}>
      <label htmlFor={id} className="text-ui-base font-medium text-foreground">
        {text("link")}
      </label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          size="lg"
          type="url"
          inputMode="url"
          value={url}
          disabled={disabled || resolving}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://"
          aria-invalid={message?.failed ?? false}
          aria-describedby={message ? `${id}-message` : undefined}
          className="min-w-40 flex-1 compact-web:text-mobile-input-safe"
          data-testid={TID_CONNECTIONS_PICKER_LINK}
          onChange={(event) => {
            setUrl(event.target.value);
            setMessage(null);
          }}
        />
        <Button
          type="submit"
          size="lg"
          variant="outline"
          disabled={disabled || resolving || !url.trim()}
          data-testid={TID_CONNECTIONS_PICKER_LINK_ADD}
        >
          {text(resolving ? "linkResolving" : "linkAdd")}
        </Button>
      </div>
      {message ? (
        <p
          id={`${id}-message`}
          role={message.failed ? "alert" : "status"}
          className={
            message.failed ? "text-ui-sm text-destructive" : "text-ui-sm text-foreground-subtle"
          }
        >
          {message.text}
        </p>
      ) : null}
    </form>
  );
}
