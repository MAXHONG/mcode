import type { MessagePort } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { ChannelClient, MessagePortProtocol, ProxyChannel } from "@mcode/rpc";
import {
  IAssistantDocumentsService,
  IConnectorPluginsService,
  IConnectorsService,
  ICredentialService,
  IDocumentAssistantService,
  ISettingService,
  ServiceCollection,
} from "@mcode/services";
import { createServerWebRemoteControl } from "../src/web-remote-control/serverWebRemoteControl.js";
import type * as ManagerModule from "../src/web-remote-control/webRemoteControlManager.js";

type ManagerOptions = Parameters<typeof ManagerModule.createWebRemoteControlManager>[0];
const captured = vi.hoisted(() => ({ options: null as unknown }));

// 只替换中转和配对；手机连上之后能调用哪些服务，走的是真实代码。
vi.mock("../src/web-remote-control/webRemoteControlManager.js", () => ({
  createWebRemoteControlManager: (options: unknown) => {
    captured.options = options;
    return { restorePreviouslyEnabled: async () => false };
  },
}));
vi.mock("@mcode/services/node", () => ({ ensureTelemetryDeviceMid: async () => "device" }));

describe("connectors over the Linux web remote control", () => {
  it("手机直接调用 connectors、connectorPlugins 和公司文档助手被拒绝，其他服务照常", async () => {
    const getOverview = vi.fn(async () => ({ connectors: [], accounts: [] }));
    const listPlugins = vi.fn(async () => []);
    const listThreads = vi.fn(async () => []);
    const listDocuments = vi.fn(async () => ({}));
    const services = new ServiceCollection()
      .register(ISettingService, { get: async () => ({}) } as unknown as ISettingService)
      .register(ICredentialService, {
        load: async () => null,
        save: async () => {},
        delete: async () => {},
      } as unknown as ICredentialService)
      .register(IConnectorsService, { getOverview } as unknown as IConnectorsService)
      .register(IConnectorPluginsService, { listPlugins } as unknown as IConnectorPluginsService)
      .register(IDocumentAssistantService, {
        listThreads,
      } as unknown as IDocumentAssistantService)
      .register(IAssistantDocumentsService, {
        listDocuments,
      } as unknown as IAssistantDocumentsService);
    const logger = { info: () => {}, warn: () => {}, error: () => {} };
    await createServerWebRemoteControl({ services, workspacePath: "/workspace", logger });
    const { attachWorkspaceHost, releaseWorkspaceHostAttachment } =
      captured.options as ManagerOptions;
    const attachment = await attachWorkspaceHost(1, {
      kind: "local",
      workspacePath: "/workspace",
    } as Parameters<ManagerOptions["attachWorkspaceHost"]>[1]);
    const port = attachment.port as unknown as MessagePort;
    const protocol = new MessagePortProtocol({
      addEventListener: (_type, listener) => port.on("message", listener as never),
      removeEventListener: () => {},
      postMessage: (data) => port.postMessage(data),
      start: () => port.start(),
      close: () => port.close(),
    });
    const client = new ChannelClient(protocol);
    const remote = <T extends object>(name: string) =>
      ProxyChannel.toService<T>(client.getChannel(name));
    try {
      await expect(remote<ISettingService>(ISettingService.channelName).get()).resolves.toEqual({});
      await expect(
        remote<IConnectorsService>(IConnectorsService.channelName).getOverview(),
      ).rejects.toThrow();
      expect(getOverview).not.toHaveBeenCalled();
      await expect(
        remote<IConnectorPluginsService>(IConnectorPluginsService.channelName).listPlugins(),
      ).rejects.toThrow();
      expect(listPlugins).not.toHaveBeenCalled();
      await expect(
        remote<IDocumentAssistantService>(IDocumentAssistantService.channelName).listThreads({
          limit: 1,
        }),
      ).rejects.toThrow();
      await expect(
        remote<IAssistantDocumentsService>(IAssistantDocumentsService.channelName).listDocuments({
          query: "",
        }),
      ).rejects.toThrow();
      expect(listThreads).not.toHaveBeenCalled();
      expect(listDocuments).not.toHaveBeenCalled();
    } finally {
      client.dispose();
      releaseWorkspaceHostAttachment(attachment.attachmentId);
    }
  });
});
