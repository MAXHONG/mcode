import {
  LIBRARY_QUERY_SOURCES,
  LibraryError,
  type LibraryModelRef,
  type LibrarySettings,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IMcodeAgentService } from "#src/mcode-agent/mcodeAgent.js";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import { createPrivateModelGateway } from "#src/private-model/index.js";
import type { LibraryModelGateway, LibraryModelRequest } from "./catalog.js";

interface LibraryModelGatewayDeps {
  agent: Pick<IMcodeAgentService, "generateWorkspaceText">;
  models: Pick<IModelSelectionService, "getView">;
  readSettings(): Promise<LibrarySettings>;
  workspaceDir(): string;
  logger: ServiceLogger;
}

type Purpose = LibraryModelRequest["purpose"];

export function createLibraryModelGateway(deps: LibraryModelGatewayDeps): LibraryModelGateway {
  const gateway = createPrivateModelGateway<Purpose>({
    agent: deps.agent,
    models: deps.models,
    chosen: async (purpose) => chosenModel(await deps.readSettings(), purpose),
    querySources: LIBRARY_QUERY_SOURCES,
    workspaceDir: deps.workspaceDir,
    failure: (code) => new LibraryError(code),
    logger: deps.logger,
  });
  return {
    ...gateway,
    revoke: (settings) => gateway.revoke((purpose) => chosenModel(settings, purpose)),
  };
}

function chosenModel(settings: LibrarySettings, purpose: Purpose): LibraryModelRef | null {
  return purpose === "answer"
    ? (settings.answerModel ?? settings.readerModel)
    : settings.readerModel;
}
