import { useId, useState, type FormEvent } from "react";
import {
  MAX_COMPANY_SITE_NAME_LENGTH,
  MAX_SAVED_COMPANY_SITES,
  normalizeCompanySiteUrl,
  type CompanySite,
} from "@mcode/shared";
import { TID_COMPANY_SITE_FORM } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { CompanySiteDraft, SaveCompanySiteResult } from "./contract.js";

type FormIssue = "invalid" | Exclude<SaveCompanySiteResult, "saved">;

/** 添加或修改一个公司网址。新标签页和设置里共用。 */
export function CompanySiteForm({
  site,
  onSave,
  onClose,
}: {
  site?: CompanySite;
  onSave: (draft: CompanySiteDraft) => Promise<SaveCompanySiteResult>;
  onClose: () => void;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `companySites.form.${id}` });
  const issueId = useId();
  const [url, setUrl] = useState(site?.url ?? "");
  const [name, setName] = useState(site?.name ?? "");
  const [issue, setIssue] = useState<FormIssue | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizeCompanySiteUrl(url);
    if (!normalized) {
      setIssue("invalid");
      return;
    }
    setSaving(true);
    const result = await onSave({
      url: normalized,
      name: name.trim() || new URL(normalized).hostname.slice(0, MAX_COMPANY_SITE_NAME_LENGTH),
    });
    setSaving(false);
    if (result === "saved") onClose();
    else setIssue(result);
  };

  return (
    <form
      className="flex min-w-0 flex-wrap items-center gap-2"
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      data-testid={TID_COMPANY_SITE_FORM}
    >
      <Input
        autoFocus
        size="lg"
        className="min-w-48 flex-[3_1_12rem] compact-web:text-mobile-input-safe"
        inputMode="url"
        spellCheck={false}
        value={url}
        placeholder={text("urlPlaceholder")}
        aria-label={text("url")}
        aria-invalid={issue === "invalid" || issue === "duplicate" || undefined}
        aria-describedby={issue ? issueId : undefined}
        onChange={(event) => {
          setUrl(event.target.value);
          setIssue(null);
        }}
      />
      <Input
        size="lg"
        className="min-w-32 flex-[2_1_8rem] compact-web:text-mobile-input-safe"
        maxLength={MAX_COMPANY_SITE_NAME_LENGTH}
        value={name}
        placeholder={text("namePlaceholder")}
        aria-label={text("name")}
        onChange={(event) => setName(event.target.value)}
      />
      <div className="flex shrink-0 gap-2">
        <Button type="submit" size="lg" disabled={saving || !url.trim()}>
          {intl.formatMessage({ id: "common.save" })}
        </Button>
        <Button type="button" size="lg" variant="ghost" onClick={onClose}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
      </div>
      {issue ? (
        <p id={issueId} role="alert" className="basis-full text-ui-sm text-destructive">
          {intl.formatMessage(
            { id: `companySites.form.issue.${issue}` },
            { count: MAX_SAVED_COMPANY_SITES },
          )}
        </p>
      ) : null}
    </form>
  );
}
