import type {
  IBroadcastService,
  IInboxAgentsService,
  IInboxService,
  IInboxSettingsService,
} from "@mcode/services";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";

export interface InboxServices {
  inbox: IInboxService | null;
  settings: IInboxSettingsService | null;
  agents: IInboxAgentsService | null;
  broadcast: IBroadcastService | null;
}

/** 收件箱只属于本机 Host：打开 SSH/WSL 工作区时也读本机服务，不跟随当前标签页切换。 */
export function useInboxServices(): InboxServices {
  const services = useOptionalBaseWorkspaceServices();
  return {
    inbox: services?.inboxService ?? null,
    settings: services?.inboxSettingsService ?? null,
    agents: services?.inboxAgentsService ?? null,
    broadcast: services?.broadcastService ?? null,
  };
}
