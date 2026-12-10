import { CopyIcon, FolderCogIcon, FolderOpenIcon, RotateCcwIcon } from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

/**
 * 页头「存储位置」入口：完整路径与目录操作收进一个菜单。
 * 修复原因：路径原本挤在标签栏右侧被 max-w 截断，目录按钮与筛选按钮挤成一行，页头混乱。
 */
export function FavoritesStorageMenu({
  storageDir,
  isCustomDir,
  canOpenFolder,
  onOpenFolder,
  onCopyPath,
  onChangeFolder,
  onResetFolder,
}: {
  storageDir: string;
  isCustomDir: boolean;
  canOpenFolder: boolean;
  onOpenFolder: () => void;
  onCopyPath: () => void;
  onChangeFolder: () => void;
  onResetFolder: () => void;
}) {
  const { intl } = useMcodeIntl();
  const label = intl.formatMessage({ id: "favorites.storage.menuLabel" });

  return (
    <DropdownMenu>
      <ControlHintTooltip title={label} side="bottom">
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            aria-label={label}
            data-testid="favorites-storage-menu"
            className="text-foreground-subtle hover:text-foreground"
          >
            <FolderCogIcon className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
      </ControlHintTooltip>
      <DropdownMenuContent align="end" className="w-80">
        <div className="flex flex-col gap-1 px-2 py-1.5">
          <span className="text-ui-xs font-medium text-foreground-subtlest">
            {intl.formatMessage({
              id: isCustomDir ? "favorites.storage.customDir" : "favorites.storage.defaultDir",
            })}
          </span>
          <span
            className="select-text break-all font-mono text-ui-xs text-foreground-subtle"
            data-testid="favorites-storage-path"
          >
            {storageDir}
          </span>
        </div>
        <DropdownMenuSeparator />
        {canOpenFolder ? (
          <DropdownMenuItem onSelect={onOpenFolder}>
            <FolderOpenIcon className="text-foreground-subtle" aria-hidden="true" />
            {intl.formatMessage({ id: "favorites.action.openFolder" })}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={onCopyPath} disabled={!storageDir}>
          <CopyIcon className="text-foreground-subtle" aria-hidden="true" />
          {intl.formatMessage({ id: "favorites.action.copyPath" })}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onChangeFolder}>
          <FolderCogIcon className="text-foreground-subtle" aria-hidden="true" />
          {intl.formatMessage({ id: "favorites.action.changeFolderMenu" })}
        </DropdownMenuItem>
        {isCustomDir ? (
          <DropdownMenuItem onSelect={onResetFolder}>
            <RotateCcwIcon className="text-foreground-subtle" aria-hidden="true" />
            {intl.formatMessage({ id: "favorites.action.resetFolderMenu" })}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
