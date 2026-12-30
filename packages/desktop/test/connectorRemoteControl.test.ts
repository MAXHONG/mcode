import { describe, expect, it } from "vitest";
import type { IChannelServer, IServerChannel } from "@mcode/rpc";
import {
  IAssistantDocumentsService,
  IConnectorPluginsService,
  IConnectorsService,
  ICredentialService,
  IDocumentAssistantService,
  ServiceCollection,
} from "@mcode/services";
import { exposeWindowHostAttachmentServices } from "../src/host/windowHostAttachmentRpcPolicy.js";

/**
 * 手机远控看不到连接管理和公司文档助手，直接调用也被拒绝。规则见
 * docs/connectors/2026-12-23-connectors-spec.md 第 1 节、
 * docs/document-assistant/2026-12-23-document-assistant-spec.md 第 1 节。
 */
function channelsFor(clientMode: "web-remote-replayable" | "desktop-continuous"): string[] {
  const channels = new Map<string, IServerChannel<string>>();
  const services = new ServiceCollection()
    .register(IConnectorsService, {} as IConnectorsService)
    .register(IConnectorPluginsService, {} as IConnectorPluginsService)
    .register(IDocumentAssistantService, {} as IDocumentAssistantService)
    .register(IAssistantDocumentsService, {} as IAssistantDocumentsService)
    .register(ICredentialService, {
      load: async () => null,
      save: async () => {},
      delete: async () => {},
    } as unknown as ICredentialService);
  exposeWindowHostAttachmentServices({
    server: {
      registerChannel: (name: string, channel: IServerChannel<string>) => {
        channels.set(name, channel);
      },
    } as IChannelServer,
    services,
    clientMode,
    attachmentScope: { kind: "local" },
  });
  return [...channels.keys()];
}

describe("connectors over remote control", () => {
  it("手机连接时不发布 connectors、connectorPlugins 和公司文档助手，本机桌面照常发布", () => {
    expect(channelsFor("web-remote-replayable")).toEqual([ICredentialService.channelName]);
    expect(channelsFor("desktop-continuous")).toEqual(
      expect.arrayContaining([
        IConnectorsService.channelName,
        IConnectorPluginsService.channelName,
        IDocumentAssistantService.channelName,
        IAssistantDocumentsService.channelName,
      ]),
    );
  });
});
