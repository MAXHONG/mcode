import { ChannelClient, ChannelServer, createQueuePair, ProxyChannel } from "@mcode/rpc";
import { ServiceCollection, type ServiceDescriptor } from "@mcode/services";
import { ServiceChannels } from "@mcode/shared";
import { describe, expect, it, vi } from "vitest";
import { exposeWindowHostAttachmentServices } from "../src/host/windowHostAttachmentRpcPolicy.js";
import { phoneServiceOverrides } from "../../server/src/web-remote-control/serverWebRemoteControl.js";
import { createConnectors } from "../../services/src/connectors/index.js";
import { createInbox } from "../../services/src/inbox/index.js";

/**
 * 手机远控直接调用服务时的边界，桌面和 Linux 网页版各有一条路。
 * 规则见 docs/inbox/2026-12-23-inbox-spec.md 第 1 节第 7 条、docs/connectors/2026-12-23-connectors-spec.md 第 1 节第 8 条。
 */
type Service = Record<string, (input: unknown) => Promise<unknown>>;

/** 方法名从真实的服务上取，以后新增的方法也会查到；这里只记下有没有被调用，不真的执行。 */
function realServices(): Map<string, Service> {
  const messaging = { attach: () => () => {} };
  const inbox = createInbox({ messaging } as unknown as Parameters<typeof createInbox>[0]);
  const connectors = createConnectors({
    drivers: [],
  } as unknown as Parameters<typeof createConnectors>[0]);
  const real: Array<[string, object]> = [
    [ServiceChannels.Inbox, inbox.service],
    [ServiceChannels.InboxSettings, inbox.settings],
    [ServiceChannels.InboxAgents, inbox.agents],
    [ServiceChannels.Connectors, connectors.service],
  ];
  return new Map(
    real.map(([channel, service]) => [
      channel,
      Object.fromEntries(Object.keys(service).map((name) => [name, vi.fn(async () => "called")])),
    ]),
  );
}

const ROUTES: Record<string, (services: ServiceCollection, server: ChannelServer) => void> = {
  桌面版: (services, server) =>
    exposeWindowHostAttachmentServices({
      server,
      services,
      clientMode: "web-remote-replayable",
      attachmentScope: { kind: "local" },
    }),
  "Linux 网页版": (services, server) =>
    services.exposeOnChannelServer(server, phoneServiceOverrides(services)),
};

describe.each(Object.keys(ROUTES))("手机远控的服务边界：%s", (route) => {
  /** 从手机那一头把一个服务的全部方法各调一次，返回调得通的和被拒绝的原因。 */
  async function callAll(channel: string) {
    const services = new ServiceCollection();
    const fakes = realServices();
    for (const [channelName, service] of fakes)
      services.register({ channelName } as ServiceDescriptor<Service>, service);
    const [phone, host] = createQueuePair();
    ROUTES[route]!(services, new ChannelServer(host, "host"));
    const remote = ProxyChannel.toService<Service>(new ChannelClient(phone).getChannel(channel));

    const service = fakes.get(channel)!;
    const names = Object.keys(service).sort();
    const results = await Promise.allSettled(names.map((name) => remote[name]!({})));
    const allowed = names.filter((_, index) => results[index]!.status === "fulfilled");
    const refusals = results.flatMap((result) =>
      result.status === "rejected" ? [(result.reason as Error).message] : [],
    );
    // 拒绝不能只是不返回结果：方法本身也不能执行。
    const executed = names.filter((name) => vi.mocked(service[name]!).mock.calls.length > 0);
    expect(executed).toEqual(allowed);
    return { names, allowed, refusals };
  }

  it("收件箱只能看、改草稿、确认发送和写摘要", async () => {
    const { allowed, refusals } = await callAll(ServiceChannels.Inbox);
    expect(allowed).toEqual([
      "confirmSend",
      "createDigest",
      "editDraft",
      "editItem",
      "getItem",
      "getOverview",
      "listConversations",
      "listDigests",
      "listItems",
      "resolveSend",
    ]);
    expect(refusals.length).toBeGreaterThan(0);
    expect(new Set(refusals)).toEqual(new Set(["inbox:not-allowed-here"]));
  });

  it.each([ServiceChannels.InboxSettings, ServiceChannels.InboxAgents, ServiceChannels.Connectors])(
    "%s 全部拒绝",
    async (channel) => {
      const { names, allowed } = await callAll(channel);
      expect(names.length).toBeGreaterThan(0);
      expect(allowed).toEqual([]);
    },
  );
});
