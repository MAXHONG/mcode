import type {
  IAssistantDocumentsService,
  IBroadcastService,
  IConnectorsService,
  IDocumentAssistantService,
  ILibraryService,
} from "@mcode/services";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";

export interface WorkbenchServices {
  /** 手机远控、旧版服务端没有这两个服务，入口都不显示。 */
  assistant: IDocumentAssistantService | null;
  documents: IAssistantDocumentsService | null;
  library: ILibraryService | null;
  connectors: IConnectorsService | null;
  broadcast: IBroadcastService | null;
}

/** 账号和文档只属于本机 Host：打开 SSH/WSL 工作区时也用本机服务，不跟随当前标签页切换。 */
export function useWorkbenchServices(): WorkbenchServices {
  const services = useOptionalBaseWorkspaceServices();
  return {
    assistant: services?.documentAssistantService ?? null,
    documents: services?.assistantDocumentsService ?? null,
    library: services?.libraryService ?? null,
    connectors: services?.connectorsService ?? null,
    broadcast: services?.broadcastService ?? null,
  };
}
