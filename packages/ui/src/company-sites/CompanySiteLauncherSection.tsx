import { Building2Icon, PlusIcon } from "lucide-react";
import { TID_NEW_TAB_COMPANY_SITES } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { SidePaneLauncherRow } from "@/plugin-ui/index.js";
import { CompanySiteForm } from "./CompanySiteForm.js";
import { displayCompanySiteUrl } from "./companySitePage.js";
import { useCompanySiteLinks } from "./links.js";
import { useSavedCompanySites } from "./useSavedCompanySites.js";
import { NEW_SITE, useSiteEditing } from "./useSiteEditing.js";

/** 新标签页里的“公司网址”一组。没有打开入口或不能管理网址时不显示。 */
export function CompanySiteLauncherSection() {
  const links = useCompanySiteLinks();
  return links?.canManageSites ? <CompanySiteLauncher onOpen={links.openSite} /> : null;
}

function CompanySiteLauncher({
  onOpen,
}: {
  onOpen: NonNullable<ReturnType<typeof useCompanySiteLinks>>["openSite"];
}) {
  const { intl } = useMcodeIntl();
  const { sites, save } = useSavedCompanySites();
  const { containerRef, editing, edit, close } = useSiteEditing();
  const adding = editing === NEW_SITE;
  const addLabel = intl.formatMessage({ id: "companySites.add" });

  return (
    <section ref={containerRef} className="min-w-0" data-testid={TID_NEW_TAB_COMPANY_SITES}>
      <div className="mb-2 flex items-center justify-between gap-2 pl-2">
        <h2 className="text-ui-lg font-semibold text-foreground">
          {intl.formatMessage({ id: "companySites.title" })}
        </h2>
        {sites.length > 0 && !adding ? (
          <span className="contents" data-edits-site={NEW_SITE}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-foreground-subtle"
              onClick={() => edit(NEW_SITE)}
            >
              <PlusIcon />
              {addLabel}
            </Button>
          </span>
        ) : null}
      </div>
      {adding ? (
        <div className="mb-2 pl-2">
          <CompanySiteForm onSave={save} onClose={close} />
        </div>
      ) : null}
      <div className="grid min-w-0 grid-cols-1 gap-x-8 gap-y-1 @min-[36rem]/launcher:grid-cols-2">
        {sites.map((site) => (
          <SidePaneLauncherRow
            key={site.id}
            itemId={`company-site:${site.id}`}
            icon={Building2Icon}
            label={site.name}
            description={displayCompanySiteUrl(site.url)}
            onOpen={() => onOpen(site)}
          />
        ))}
        {sites.length === 0 && !adding ? (
          <div className="contents" data-edits-site={NEW_SITE}>
            <SidePaneLauncherRow
              itemId="company-site-add"
              icon={PlusIcon}
              label={addLabel}
              description={intl.formatMessage({ id: "companySites.addHint" })}
              actionLabel={intl.formatMessage({ id: "companySites.addAction" })}
              onOpen={() => edit(NEW_SITE)}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
