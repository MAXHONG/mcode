import { memo, useCallback, useState } from "react";
import { DownloadIcon, FileCode2Icon, FileTextIcon } from "lucide-react";
import {
  formatConversationExport,
  textFromMcodeMessageParts,
  type ConversationExportTurn,
  type ExportFormat,
} from "@mcode/shared";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import type { ConversationExportMenuButtonProps } from "./contract.js";
import { exportTextToFile } from "./exportFile.js";
import { buildFavoriteExportLabels, exportMimeType } from "./favoritesFormat.js";

function deriveProjectName(workspacePath: string): string | undefined {
  const normalized = workspacePath.replace(/[\\/]+$/u, "");
  const leaf = normalized.split(/[\\/]/u).pop()?.trim();
  return leaf || undefined;
}

export const ConversationExportMenuButton = memo(function ConversationExportMenuButton({
  sessionId,
  workspacePath,
  workspaceIdentity,
  title,
  projectName,
  disabled = false,
}: ConversationExportMenuButtonProps) {
  const { intl } = useMcodeIntl();
  const platform = useOptionalPlatform();
  const zcodeSessionService = useOptionalServices()?.zcodeSessionService;
  const [exporting, setExporting] = useState(false);

  const handleExport = useCallback(
    async (format: ExportFormat) => {
      if (!zcodeSessionService || exporting) return;
      setExporting(true);
      try {
        const messages = await zcodeSessionService.readSessionMessages({
          workspacePath,
          ...(workspaceIdentity?.trim() ? { workspaceIdentity } : {}),
          sessionId,
        });
        const turns: ConversationExportTurn[] = [];
        for (const msg of messages) {
          const role = msg.info.role;
          if (role !== "user" && role !== "assistant") continue;
          const text = textFromMcodeMessageParts(msg.parts).trim();
          if (!text) continue;
          turns.push({ role, content: text });
        }
        if (turns.length === 0) {
          toast(intl.formatMessage({ id: "favorites.export.emptyConversation" }), {
            variant: "warning",
          });
          return;
        }
        const formatted = formatConversationExport({
          title: title?.trim() || turns[0]?.content.slice(0, 48),
          projectName: projectName ?? deriveProjectName(workspacePath),
          turns,
          format,
          labels: buildFavoriteExportLabels(intl),
        });
        const result = await exportTextToFile(platform, {
          filename: formatted.filename,
          text: formatted.text,
          mimeType: exportMimeType(format),
        });
        if (result.cancelled) return;
        if (result.ok) {
          toast(
            intl.formatMessage(
              { id: "favorites.toast.exported" },
              { filename: formatted.filename },
            ),
            { variant: "success" },
          );
        } else {
          toast(intl.formatMessage({ id: "favorites.toast.exportFailed" }), {
            variant: "warning",
          });
        }
      } catch {
        toast(intl.formatMessage({ id: "favorites.toast.exportFailed" }), { variant: "warning" });
      } finally {
        setExporting(false);
      }
    },
    [
      exporting,
      intl,
      platform,
      projectName,
      sessionId,
      title,
      workspaceIdentity,
      workspacePath,
      zcodeSessionService,
    ],
  );

  const label = intl.formatMessage({ id: "favorites.export.conversationTrigger" });

  return (
    <DropdownMenu>
      <ControlHintTooltip title={label} side="bottom">
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            disabled={disabled || exporting || !zcodeSessionService}
            aria-label={label}
            data-testid="conversation-export-trigger"
            className="text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]"
          >
            <DownloadIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
      </ControlHintTooltip>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem onSelect={() => void handleExport("md")}>
          <FileCode2Icon className="mr-2 size-3.5 text-foreground-subtle" />
          {intl.formatMessage({ id: "favorites.export.conversationMarkdown" })}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void handleExport("txt")}>
          <FileTextIcon className="mr-2 size-3.5 text-foreground-subtle" />
          {intl.formatMessage({ id: "favorites.export.conversationPlainText" })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
