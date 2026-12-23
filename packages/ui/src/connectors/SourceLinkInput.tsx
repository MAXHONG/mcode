import { useId, useRef, useState, type FormEvent } from "react";
import type { ConnectorIssueCode, ConnectorSourceCandidate } from "@mcode/shared";
import {
  TID_CONNECTIONS_PICKER_LINK,
  TID_CONNECTIONS_PICKER_LINK_ADD,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { connectorIssueText, reportConnectorFailure } from "./connectorErrors.js";
import type { GrantGap } from "./useGrantGap.js";

/** 粘贴链接来添加列表里找不到的知识库、文件夹或文档。 */
export function SourceLinkInput({
  disabled,
  grantGap,
  onResolve,
}: {
  disabled: boolean;
  grantGap: GrantGap | null;
  onResolve(url: string): Promise<ConnectorSourceCandidate>;
}) {
  const { intl } = useMcodeIntl();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [resolving, setResolving] = useState(false);
  const [found, setFound] = useState<string | null>(null);
  const [issue, setIssue] = useState<ConnectorIssueCode | null>(null);
  const text = (key: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.picker.${key}` }, values);
  const gap = issue === "permission-missing" ? grantGap : null;

  const resolve = async (event: FormEvent) => {
    event.preventDefault();
    const link = url.trim();
    if (!link || resolving) return;
    // 查找期间“添加”会停用；焦点放回输入框，键盘用户可以接着粘贴下一个。
    input.current?.focus();
    setResolving(true);
    setFound(null);
    setIssue(null);
    try {
      const candidate = await onResolve(link);
      setUrl("");
      setFound(text(candidate.added ? "linkAlreadyAdded" : "linkFound", { name: candidate.name }));
    } catch (error) {
      setIssue(reportConnectorFailure("resolve-link", error));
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
          ref={input}
          id={id}
          size="lg"
          type="url"
          inputMode="url"
          value={url}
          disabled={disabled}
          readOnly={resolving}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://"
          aria-invalid={issue !== null}
          aria-describedby={issue || found ? `${id}-message` : undefined}
          className="min-w-40 flex-1 compact-web:text-mobile-input-safe"
          data-testid={TID_CONNECTIONS_PICKER_LINK}
          onChange={(event) => {
            setUrl(event.target.value);
            setFound(null);
            setIssue(null);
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
      {issue ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <p
            id={`${id}-message`}
            role="alert"
            className="min-w-0 break-words text-ui-sm text-destructive"
          >
            {gap ? gap.message : connectorIssueText(intl, issue)}
          </p>
          {gap?.request ? (
            <Button type="button" variant="outline" onClick={gap.request}>
              {intl.formatMessage({ id: "connections.grant.request" })}
            </Button>
          ) : null}
        </div>
      ) : found ? (
        <p id={`${id}-message`} role="status" className="text-ui-sm text-foreground-subtle">
          {found}
        </p>
      ) : null}
    </form>
  );
}
