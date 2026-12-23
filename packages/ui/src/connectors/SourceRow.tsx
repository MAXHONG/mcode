import {
  EllipsisIcon,
  ExternalLinkIcon,
  ListChecksIcon,
  TriangleAlertIcon,
  UnlinkIcon,
} from "lucide-react";
import type { ConnectorAccount, ConnectorReadPolicy, ConnectorSource } from "@mcode/shared";
import {
  TID_CONNECTIONS_SOURCE,
  TID_CONNECTIONS_SOURCE_MENU,
  testId,
} from "@mcode/shared/test-ids";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip, PanelIconButton } from "@/panel-kit/index.js";
import { useConnections } from "./connectionsController.js";
import { useConnectorFormats } from "./connectorText.js";
import { isWebUrl } from "./connectorView.js";
import { IssueText } from "./IssueText.js";

/** 一个正在同步的知识库、文件夹或文档。 */
export function SourceRow({
  account,
  source,
}: {
  account: ConnectorAccount;
  source: ConnectorSource;
}) {
  const { intl } = useMcodeIntl();
  const formats = useConnectorFormats();
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.${id}` }, values);
  const { counts } = source;
  // 总数和已整理始终显示，其他几项没有就不占位置。
  const facts = [
    text("source.count.total", { count: formats.count(counts.total) }),
    text("source.count.ready", { count: formats.count(counts.ready) }),
    ...(["waiting", "listed", "noAccess"] as const)
      .filter((key) => counts[key] > 0)
      .map((key) => text(`source.count.${key}`, { count: formats.count(counts[key]) })),
  ];

  return (
    <li
      className="flex items-start gap-1 py-2.5 pr-2 pl-3"
      data-testid={testId(TID_CONNECTIONS_SOURCE, source.id)}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-words text-ui-base text-foreground">{source.name}</span>
          {source.syncing ? <PanelChip tone="progress">{text("account.syncing")}</PanelChip> : null}
          {source.readPolicy === "listed" ? <PanelChip>{text("policy.listed")}</PanelChip> : null}
        </div>
        {/* 第一遍还没列出东西时，“共 0 篇”会被当成这里是空的。 */}
        {counts.total > 0 || source.syncedAt !== null ? (
          <p className="mt-0.5 text-ui-sm text-foreground-subtle">{facts.join(" · ")}</p>
        ) : null}
        <p className="text-ui-sm text-foreground-subtle">
          {source.syncedAt === null
            ? text("source.neverSynced")
            : text("sync.last", { time: formats.time(source.syncedAt) })}
        </p>
        {source.issue ? (
          <div className="mt-1 flex items-start gap-1.5 text-ui-sm text-warning-surface-foreground">
            <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 break-words">
              <p>{text("source.incomplete")}</p>
              <IssueText issue={source.issue} />
            </div>
          </div>
        ) : null}
      </div>
      <SourceMenu account={account} source={source} />
    </li>
  );
}

function SourceMenu({ account, source }: { account: ConnectorAccount; source: ConnectorSource }) {
  const { intl } = useMcodeIntl();
  const { show, run } = useConnections();
  const confirm = useConfirmDialog();
  const platform = useOptionalPlatform();
  const formats = useConnectorFormats();
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.${id}` }, values);
  const { url } = source;
  const unread = source.counts.waiting + source.counts.listed;

  const readAll = async () => {
    const confirmed = await confirm({
      title: text("readAll.title"),
      description: text("readAll.description", { count: formats.count(unread) }),
      confirmLabel: text("readAll.confirm"),
    });
    if (!confirmed) return;
    await run("read-all", (service) =>
      service.editSource({ kind: "read-all", sourceId: source.id }),
    );
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <PanelIconButton
          label={text("source.menu", { name: source.name })}
          icon={EllipsisIcon}
          data-testid={testId(TID_CONNECTIONS_SOURCE_MENU, source.id)}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="text-ui-sm text-foreground-subtle">
          {text("policy.label")}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={source.readPolicy}
          onValueChange={(value) =>
            void run("read-policy", (service) =>
              service.editSource({
                kind: "read-policy",
                sourceId: source.id,
                readPolicy: value as ConnectorReadPolicy,
              }),
            )
          }
        >
          <DropdownMenuRadioItem value="auto">{text("policy.auto")}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="listed">{text("policy.listed")}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {unread > 0 ? (
          <DropdownMenuItem onSelect={() => void readAll()}>
            <ListChecksIcon />
            {text("readAll.open")}
          </DropdownMenuItem>
        ) : null}
        {url && isWebUrl(url) ? (
          <DropdownMenuItem onSelect={() => platform?.openExternal(url)}>
            <ExternalLinkIcon />
            {text("openInBrowser")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          variant="destructive"
          onSelect={() => show({ kind: "stop-source", account, source })}
        >
          <UnlinkIcon />
          {text("removal.openSource")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
