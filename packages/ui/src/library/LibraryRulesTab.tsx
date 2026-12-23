import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { LIBRARY_LIMITS, type LibraryOverview, type LibraryRule } from "@mcode/shared";
import { TID_LIBRARY_RULE, TID_LIBRARY_RULE_ADD } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useLibraryErrorToast } from "./libraryErrors.js";
import { LibraryIconButton } from "./LibraryParts.js";
import type { LibraryRuleDraft } from "./LibraryRuleDialog.js";
import { useLibraryServices } from "./useLibraryServices.js";

export function LibraryRulesTab({
  overview,
  onEdit,
  onChanged,
}: {
  overview: LibraryOverview;
  onEdit: (draft: LibraryRuleDraft) => void;
  onChanged: (overview: LibraryOverview) => void;
}) {
  const { intl } = useMcodeIntl();
  const { library } = useLibraryServices();
  const showError = useLibraryErrorToast();
  const requestConfirmation = useConfirmDialog();
  const text = (id: string) => intl.formatMessage({ id: `library.rule.${id}` });
  const { rules } = overview;
  const full = rules.length >= LIBRARY_LIMITS.maxRules;

  const remove = async (rule: LibraryRule) => {
    const confirmed = await requestConfirmation({
      title: text("removeTitle"),
      description: rule.text,
      confirmLabel: intl.formatMessage({ id: "common.delete" }),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      confirmVariant: "destructive",
    });
    if (!confirmed || !library) return;
    try {
      onChanged(await library.editRule({ kind: "remove", ruleId: rule.id }));
    } catch (error) {
      showError("rule", error);
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-5 @xl/library:px-6">
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex min-w-60 flex-1 flex-col gap-1">
            <p className="text-ui-base text-foreground">{text("description")}</p>
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "library.rule.exampleLine" }, { example: text("example") })}
            </p>
          </div>
          <Button
            type="button"
            size="lg"
            disabled={full}
            data-testid={TID_LIBRARY_RULE_ADD}
            onClick={() => onEdit({ ruleId: null, text: "" })}
          >
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            {text("add")}
          </Button>
        </div>
        {full ? (
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "library.rule.full" }, { count: LIBRARY_LIMITS.maxRules })}
          </p>
        ) : null}
        {rules.length === 0 ? (
          <p className="rounded-xl bg-surface px-4 py-6 text-center text-ui-sm text-foreground-subtle">
            {text("empty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {rules.map((rule) => (
              <li
                key={rule.id}
                className="flex items-start gap-2 rounded-xl border border-card-border bg-card py-2 pr-2 pl-4"
                data-testid={TID_LIBRARY_RULE}
              >
                <p className="min-w-0 flex-1 py-1 text-ui-base leading-relaxed whitespace-pre-wrap break-words text-foreground">
                  {rule.text}
                </p>
                <LibraryIconButton
                  label={text("edit")}
                  icon={PencilIcon}
                  onClick={() => onEdit({ ruleId: rule.id, text: rule.text })}
                />
                <LibraryIconButton
                  label={text("remove")}
                  icon={Trash2Icon}
                  className="hover:text-destructive"
                  onClick={() => void remove(rule)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
