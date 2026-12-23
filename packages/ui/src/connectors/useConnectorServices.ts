import type { IBroadcastService, IConnectorsService, ILibraryService } from "@mcode/services";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";

export interface ConnectorServices {
  connectors: IConnectorsService | null;
  library: ILibraryService | null;
  broadcast: IBroadcastService | null;
}

/** 账号只属于本机 Host：打开 SSH/WSL 工作区时也读本机服务，不跟随当前标签页切换。 */
export function useConnectorServices(): ConnectorServices {
  const services = useOptionalBaseWorkspaceServices();
  return {
    connectors: services?.connectorsService ?? null,
    library: services?.libraryService ?? null,
    broadcast: services?.broadcastService ?? null,
  };
}
