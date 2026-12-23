import type { MessagePort } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { ChannelClient, MessagePortProtocol, ProxyChannel } from "@mcode/rpc";
import {
  IConnectorsService,
  ICredentialService,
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
  it("手机直接调用 connectors 被拒绝，其他服务照常", async () => {
    const getOverview = vi.fn(async () => ({ connectors: [], accounts: [] }));
    const services = new ServiceCollection()
      .register(ISettingService, { get: async () => ({}) } as unknown as ISettingService)
      .register(ICredentialService, {
        load: async () => null,
        save: async () => {},
        delete: async () => {},
      } as unknown as ICredentialService)
      .register(IConnectorsService, { getOverview } as unknown as IConnectorsService);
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
    } finally {
      client.dispose();
      releaseWorkspaceHostAttachment(attachment.attachmentId);
    }
  });
});
