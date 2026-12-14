import { useId, useState, type ReactNode } from "react";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { type McpServerStatus, type McodeMcpServer } from "@mcode/shared";
import {
  TID_MCP_OPEN_AUTHORIZATION_BUTTON,
  TID_MCP_SERVER_ROW,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { settingsResourceRowInteraction } from "@/settings/settingsResourceRowInteraction.js";
import { SettingsScopeBadge } from "@/settings/SettingsScopeBadge.js";
import {
  McpFailurePresentation,
  resolveMcpFailureMessageId,
} from "@/settings/McpFailurePresentation.js";
import { SettingsResourceList } from "@/settings/SettingsResourceGroup.js";
import { runUserAction } from "@/lib/userActionTelemetry.js";
import {
  ChevronDown,
  ChevronRight,
  CircleIcon,
  Cable,
  LoaderCircle,
  ExternalLink,
  Plus,
} from "lucide-react";

export function McpStatusDot({
  status,
  attention = false,
  disabled = false,
  reason,
}: {
  status?: McpServerStatus;
  attention?: boolean;
  disabled?: boolean;
  reason: string;
}) {
  const color = disabled
    ? "text-foreground-subtlest"
    : status === "connected"
      ? "text-green-500"
      : status === "connecting"
        ? "text-yellow-500"
        : status === "error"
          ? "text-red-500"
          : attention || status === "untrusted"
            ? "text-warning"
            : "text-foreground-subtlest";

  const icon =
    !disabled && status === "connecting" ? (
      <LoaderCircle className={`size-3 shrink-0 animate-spin ${color}`} aria-hidden="true" />
    ) : (
      <CircleIcon className={`size-2.5 shrink-0 fill-current ${color}`} aria-hidden="true" />
    );

  return (
    <ControlHintTooltip title={reason} className="max-w-64">
      <span className="inline-flex cursor-help items-center">{icon}</span>
    </ControlHintTooltip>
  );
}

function ScopeBadge({ scope }: { scope?: string }) {
  const normalizedScope = scope === "workspace" ? "workspace" : "user";
  return <SettingsScopeBadge scope={normalizedScope} includeMcpTestAttribute />;
}

/** 目录是连接快照的只读投影；编辑、信任和开关仍由原行处理。 */
export function McpToolCatalog({
  name,
  enabled,
  server,
  children,
}: {
  name: string;
  enabled: boolean;
  server: Pick<McodeMcpServer, "status" | "authorization" | "toolCount" | "tools">;
  children: (trigger: ReactNode) => ReactNode;
}) {
  const { intl } = useMcodeIntl();
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const label = (id: string) => intl.formatMessage({ id: `settings.mcp.catalog.${id}` });
  const state = !enabled
    ? "disabled"
    : server.authorization?.authorizationUrl
      ? "authorization"
      : (server.status ?? "unknown");
  const ready = state === "connected";
  const tools = ready ? server.tools : undefined;
  const count = tools?.length ?? server.toolCount;
  const total =
    ready && count !== undefined
      ? intl.formatMessage({ id: "settings.mcp.status.toolCount" }, { count })
      : label("tools");
  const filter = query.trim().toLowerCase();
  const results =
    expanded && tools && filter
      ? tools.filter(
          (tool) =>
            tool.name.toLowerCase().includes(filter) ||
            tool.description?.toLowerCase().includes(filter),
        )
      : tools;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const trigger = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-expanded={expanded}
      aria-controls={expanded ? panelId : undefined}
      aria-label={intl.formatMessage({ id: "settings.mcp.catalog.toggle" }, { name, total })}
      data-testid={testId("mcp-tools-toggle", name)}
      className="max-w-full gap-1 text-ui-sm text-foreground-subtle"
      onClick={(event) => {
        event.stopPropagation();
        if (expanded) setQuery("");
        setExpanded(!expanded);
      }}
    >
      <span>{label(state)}</span>
      <span aria-hidden="true" className="text-foreground-subtlest">
        ·
      </span>
      <span>{total}</span>
      <Chevron className="size-3.5 shrink-0" aria-hidden="true" />
    </Button>
  );

  return (
    <>
      {children(trigger)}
      {expanded ? (
        <section
          id={panelId}
          data-testid={testId("mcp-tools-panel", name)}
          aria-label={intl.formatMessage({ id: "settings.mcp.catalog.toggle" }, { name, total })}
          className="mx-3 mb-3 min-w-0 space-y-3 rounded-lg border border-border bg-background p-3 sm:ml-16"
        >
          {!tools?.length ? (
            <p role="status" className="text-ui-sm text-foreground-subtle">
              {label(ready ? (tools || count === 0 ? "empty" : "legacy") : state + "Hint")}
            </p>
          ) : (
            <>
              <SettingsSearchInput
                placeholder={label("search")}
                aria-label={label("search")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onClear={() => setQuery("")}
                clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
              />
              {results?.length ? (
                <ul className="max-h-80 divide-y divide-border overflow-y-auto overscroll-contain select-text">
                  {results.map((tool, index) => (
                    <li
                      key={`${tool.name}:${index}`}
                      className="space-y-1 py-2 first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <code
                          dir="auto"
                          className="min-w-0 text-ui-sm font-medium break-all text-foreground"
                        >
                          {tool.name}
                        </code>
                        {tool.appOnly ? (
                          <span className="rounded-md bg-surface px-1.5 text-ui-xs text-foreground-subtle">
                            {label("appOnly")}
                          </span>
                        ) : null}
                      </div>
                      <p dir="auto" className="text-ui-sm wrap-anywhere text-foreground-subtle">
                        {tool.description || label("noDescription")}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p role="status" className="text-ui-sm text-foreground-subtle">
                  {label("noMatches")}
                </p>
              )}
            </>
          )}
        </section>
      ) : null}
    </>
  );
}

function McpServerItem({
  server,
  onEdit,
  onToggle,
  onOpenAuthorization,
  onTrust,
  hideMetadata,
}: {
  server: McodeMcpServer;
  onEdit: (server: McodeMcpServer) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onOpenAuthorization?: (server: McodeMcpServer) => void;
  onTrust?: (server: McodeMcpServer) => void;
  hideMetadata: boolean;
}) {
  const { intl } = useMcodeIntl();
  const typeLabel = server.config.command
    ? "stdio"
    : (server.config.type ?? (server.config.url ? "http" : "?"));
  const canEdit = !server.location || server.location.source === "mcode";
  const canOpenAuthorization = Boolean(server.authorization?.authorizationUrl);
  const openAuthorizationLabel = intl.formatMessage({
    id: "settings.mcp.oauth.openAuthorization",
  });
  const statusReason = intl.formatMessage({
    id:
      server.status === "untrusted"
        ? "settings.mcp.trust.pending"
        : server.status === "error"
          ? resolveMcpFailureMessageId(server.failureKind)
          : server.status === "connected"
            ? "settings.mcp.status.connectedReason"
            : server.status === "connecting"
              ? "settings.mcp.status.connectingReason"
              : server.status === "disconnected"
                ? "settings.mcp.status.disconnectedReason"
                : "settings.mcp.status.unknownReason",
  });

  // 工作区声明只在 Host 脱敏的审核摘要中展示，列表不能先泄露 args/URL 里的凭据。
  const description =
    server.scope === "workspace"
      ? typeLabel
      : server.config.url
        ? `${typeLabel} · ${server.config.url}`
        : server.config.command
          ? `${typeLabel} · ${server.config.command} ${(server.config.args ?? []).join(" ")}`
          : typeLabel;

  return (
    <McpToolCatalog name={server.name} enabled={server.enabled} server={server}>
      {(trigger) => (
        <div
          className={`grid cursor-default ${server.scope === "workspace" && onTrust ? "grid-cols-[auto_minmax(0,1fr)] sm:grid-cols-[auto_minmax(0,1fr)_auto]" : "grid-cols-[auto_minmax(0,1fr)_auto]"} items-center gap-3 px-4 py-3 transition-colors ${canEdit ? "hover:bg-hover" : ""}`}
          {...settingsResourceRowInteraction(canEdit ? () => onEdit(server) : undefined)}
          data-mcp-status={server.status ?? ""}
          data-mcp-tool-count={server.toolCount}
          data-testid={testId(TID_MCP_SERVER_ROW, server.name)}
        >
          <div
            className="relative flex size-9 shrink-0 items-center justify-center rounded-xl bg-background text-foreground-subtle"
            data-mcp-status-dot-placement="icon-corner"
          >
            <Cable className="size-4" aria-hidden="true" />
            <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-background">
              <McpStatusDot status={server.status} reason={statusReason} />
            </span>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-ui-base font-medium text-foreground">
                {server.name}
              </span>
              {!hideMetadata ? <ScopeBadge scope={server.scope} /> : null}
              {trigger}
            </div>
            <div className="mt-1 truncate text-ui-sm text-foreground-subtle">{description}</div>
            {server.scope === "workspace" &&
            (server.workspaceTrust || server.status === "untrusted") ? (
              <div
                className="mt-1 text-ui-sm text-foreground-subtle"
                data-mcp-trusted={server.workspaceTrust?.trusted ?? false}
              >
                {intl.formatMessage({
                  id: server.workspaceTrust?.trusted
                    ? "settings.mcp.trust.trusted"
                    : "settings.mcp.trust.pending",
                })}
              </div>
            ) : null}
            {server.status === "error" ? (
              <McpFailurePresentation error={server.error} failureKind={server.failureKind} />
            ) : null}
          </div>
          {/* 手机窄屏把新增信任按钮放到下一行，避免挤压声明名称和信任状态。 */}
          <div
            className={`flex shrink-0 items-center gap-2 ${server.scope === "workspace" && onTrust ? "col-span-2 justify-self-end sm:col-span-1" : ""}`}
          >
            {server.scope === "workspace" && onTrust ? (
              <Button
                variant="outline"
                size="sm"
                disabled={!server.workspaceTrust}
                data-testid={testId("mcp-workspace-trust", server.name)}
                onClick={(event) => {
                  event.stopPropagation();
                  onTrust(server);
                }}
              >
                {intl.formatMessage({
                  id: server.workspaceTrust?.trusted
                    ? "settings.mcp.trust.revoke"
                    : "settings.mcp.trust.action",
                })}
              </Button>
            ) : null}
            {canOpenAuthorization && (
              <Button
                variant="link"
                size="sm"
                className="text-sky-500 hover:text-sky-600 dark:text-sky-400 dark:hover:text-sky-300"
                aria-label={openAuthorizationLabel}
                data-testid={testId(TID_MCP_OPEN_AUTHORIZATION_BUTTON, server.name)}
                title={openAuthorizationLabel}
                onClick={() =>
                  runUserAction({
                    input: { featureId: "extension.mcp", action: "authorize", trigger: "button" },
                    operation: () => onOpenAuthorization?.(server),
                    completed: { resultSource: "platform_result" },
                    failureStage: "mcp_authorize",
                  })
                }
              >
                <ExternalLink className="size-4" aria-hidden="true" />
                <span className="hidden sm:inline">{openAuthorizationLabel}</span>
              </Button>
            )}
            <Switch checked={server.enabled} onCheckedChange={(v) => onToggle(server.id, v)} />
          </div>
        </div>
      )}
    </McpToolCatalog>
  );
}

export function McpServerList({
  servers,
  onCreate,
  onEdit,
  onToggle,
  onOpenAuthorization,
  onTrust,
  emptyTitle,
  emptyDescription,
  hideMetadata = false,
}: {
  servers: McodeMcpServer[];
  onCreate: () => void;
  onEdit: (server: McodeMcpServer) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onOpenAuthorization?: (server: McodeMcpServer) => void;
  onTrust?: (server: McodeMcpServer) => void;
  emptyTitle: string;
  emptyDescription: string;
  hideMetadata?: boolean;
}) {
  const { intl } = useMcodeIntl();

  if (servers.length === 0) {
    return (
      <div className="overflow-hidden rounded-xl border border-dashed border-border">
        <div className="flex flex-col items-center justify-center gap-3 px-4 py-10 text-center">
          <div className="space-y-1">
            <div className="text-ui-base font-medium text-foreground">{emptyTitle}</div>
            <div className="text-ui-base text-foreground-subtle">{emptyDescription}</div>
          </div>
          <Button variant="outline" size="sm" onClick={onCreate}>
            <Plus className="size-4" />
            <span>{intl.formatMessage({ id: "settings.mcp.create.open" })}</span>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <SettingsResourceList
      items={servers}
      getKey={(server) => server.id}
      renderItem={(server) => (
        <McpServerItem
          server={server}
          onEdit={onEdit}
          onToggle={onToggle}
          onOpenAuthorization={onOpenAuthorization}
          onTrust={onTrust}
          hideMetadata={hideMetadata}
        />
      )}
    />
  );
}
