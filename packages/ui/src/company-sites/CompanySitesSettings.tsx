import { useState } from "react";
import { Building2Icon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import type { CompanySite } from "@mcode/shared";
import { TID_COMPANY_SITES_SETTINGS, TID_COMPANY_SITES_SIGN_OUT } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { CompanySiteForm } from "./CompanySiteForm.js";
import { displayCompanySiteUrl } from "./companySitePage.js";
import type { CompanySiteDraft, SaveCompanySiteResult } from "./contract.js";
import { useSavedCompanySites } from "./useSavedCompanySites.js";
import { NEW_SITE, useSiteEditing } from "./useSiteEditing.js";

/** 设置 › 浏览器 › 公司网址。网页版没有标签页和本机登录，只管理网址。 */
export function CompanySitesSettings() {
  const { intl } = useMcodeIntl();
  const platform = usePlatform();
  const { sites, save, remove } = useSavedCompanySites();
  const { containerRef, editing, edit, close } = useSiteEditing();
  const opensInPane = Boolean(platform.clearCompanySites);

  return (
    <section ref={containerRef} className="space-y-3" data-testid={TID_COMPANY_SITES_SETTINGS}>
      <h3 className="text-ui-base font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "companySites.title" })}
      </h3>
      <SettingsGroupCard>
        <SettingsRow
          searchId="companySites.title"
          label={intl.formatMessage({ id: "companySites.settings.sites" })}
          description={intl.formatMessage({
            id: opensInPane ? "companySites.settings.inPane" : "companySites.settings.inWindow",
          })}
          control={
            <span className="contents" data-edits-site={NEW_SITE}>
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={editing === NEW_SITE}
                onClick={() => edit(NEW_SITE)}
              >
                <PlusIcon />
                {intl.formatMessage({ id: "companySites.add" })}
              </Button>
            </span>
          }
          detail={
            sites.length > 0 || editing === NEW_SITE ? (
              <ul className="flex flex-col gap-1">
                {sites.map((site) => (
                  <li key={site.id} data-edits-site={site.id}>
                    {editing === site.id ? (
                      <CompanySiteForm
                        site={site}
                        onSave={(draft) => save(draft, site.id)}
                        onClose={close}
                      />
                    ) : (
                      <SavedSiteRow
                        site={site}
                        onEdit={() => edit(site.id)}
                        onRemove={() => remove(site.id)}
                      />
                    )}
                  </li>
                ))}
                {editing === NEW_SITE ? (
                  <li>
                    <CompanySiteForm
                      onSave={(draft: CompanySiteDraft) => save(draft)}
                      onClose={close}
                    />
                  </li>
                ) : null}
              </ul>
            ) : undefined
          }
        />
        {opensInPane ? <SignOutRow /> : null}
      </SettingsGroupCard>
    </section>
  );
}

function SavedSiteRow({
  site,
  onEdit,
  onRemove,
}: {
  site: CompanySite;
  onEdit: () => void;
  onRemove: () => Promise<SaveCompanySiteResult>;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) =>
    intl.formatMessage({ id: `companySites.settings.${id}` }, { name: site.name });
  const removeSite = async () => {
    if ((await onRemove()) !== "saved") toast(text("removeFailed"), { variant: "warning" });
  };
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg py-1">
      <Building2Icon className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span className="max-w-full truncate text-ui-base text-foreground">{site.name}</span>
        <span className="max-w-full truncate text-ui-sm text-foreground-subtle" title={site.url}>
          {displayCompanySiteUrl(site.url)}
        </span>
      </div>
      <PanelIconButton label={text("edit")} icon={PencilIcon} onClick={onEdit} />
      <PanelIconButton label={text("remove")} icon={Trash2Icon} onClick={() => void removeSite()} />
    </div>
  );
}

function SignOutRow() {
  const { intl } = useMcodeIntl();
  const platform = usePlatform();
  const confirm = useConfirmDialog();
  const [pending, setPending] = useState(false);
  const text = (id: string) => intl.formatMessage({ id: `companySites.signOut.${id}` });

  const signOut = async () => {
    const confirmed = await confirm({
      title: text("confirmTitle"),
      description: text("confirmDescription"),
      confirmLabel: text("action"),
      confirmVariant: "destructive",
    });
    if (!confirmed) return;
    setPending(true);
    const result = await platform.clearCompanySites?.().catch((error: unknown) => {
      logger.warn("[company-sites] 退出登录失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    setPending(false);
    toast(text(result?.success ? "done" : "failed"), result?.success ? {} : { variant: "warning" });
  };

  return (
    <SettingsRow
      label={text("title")}
      description={text("description")}
      control={
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={pending}
          onClick={() => void signOut()}
          data-testid={TID_COMPANY_SITES_SIGN_OUT}
        >
          {text("action")}
        </Button>
      }
    />
  );
}
