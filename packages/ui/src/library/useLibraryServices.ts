import type { IBroadcastService, ILibraryAnswerService, ILibraryService } from "@mcode/services";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";

export interface LibraryServices {
  library: ILibraryService | null;
  answers: ILibraryAnswerService | null;
  broadcast: IBroadcastService | null;
}

/** 资料库只属于本机 Host：打开 SSH/WSL 工作区时也读本机服务，不跟随当前标签页切换。 */
export function useLibraryServices(): LibraryServices {
  const services = useOptionalBaseWorkspaceServices();
  return {
    library: services?.libraryService ?? null,
    answers: services?.libraryAnswerService ?? null,
    broadcast: services?.broadcastService ?? null,
  };
}
