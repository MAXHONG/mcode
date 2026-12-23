import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type InboxItem, type InboxSendInput, isPrivateQuerySource } from "@mcode/shared";
import type {
  ConnectorMessaging,
  MessageSink,
  MessagingAccount,
  RemoteMessage,
} from "../src/connectors/messages.js";
import { createInbox, type InboxDependencies } from "../src/inbox/index.js";

/**
 * 收件箱的隐私和发送边界：没有指定模型就不发给任何模型；除了用户开启的固定自动回复，
 * 没有确认就不发送；确认一次最多发出一条。规则见 docs/inbox/2026-12-23-inbox-spec.md 第 1、5、6 节。
 */
const ACCOUNT = { connector: "fake", accountId: "account-1" };
const SECRETS = ["预算表", "周五下午", "陈雨桐", "运营部", "星河科技", "林小北"];
const MODEL = { providerId: "allowed", modelId: "model-a" };
const MINUTE = 60_000;

const account: MessagingAccount = {
  ...ACCOUNT,
  identity: "me-digest",
  name: "林小北",
  organization: "星河科技",
  signedIn: true,
  paused: false,
  receiving: "polling",
  checkedAt: null,
  issue: null,
  send: { notice: { "zh-CN": "以本人名义发出", "en-US": "Sent as you" } },
  agents: false,
};

function message(id: string, extra: Partial<RemoteMessage> = {}): RemoteMessage {
  const sentAt = Date.now() - MINUTE;
  return {
    id,
    conversationId: "direct-1",
    conversationTitle: "陈雨桐",
    conversationKind: "direct",
    threadId: null,
    sender: { id: "u-chen", name: "陈雨桐", kind: "user" },
    mine: false,
    mentionsMe: false,
    mentionsAll: false,
    sentAt,
    updatedAt: sentAt,
    kind: "text",
    text: "预算表周五下午能给我吗？",
    quote: null,
    attachments: [],
    recalled: false,
    read: null,
    ...extra,
  };
}

describe("inbox privacy and send boundary", () => {
  let root: string;
  let inbox: ReturnType<typeof createInbox>;
  let sink: MessageSink;
  let logs: unknown[];
  let broadcasts: string[];
  const send = vi.fn<ConnectorMessaging["send"]>();
  const history = vi.fn<ConnectorMessaging["history"]>();
  const generate = vi.fn();

  function open() {
    const log = (_context: unknown, ...line: unknown[]) => void logs.push(line);
    inbox = createInbox({
      messaging: {
        attach: (attached) => {
          sink = attached;
          return () => {};
        },
        accounts: async () => [account],
        watching: () => {},
        history,
        refresh: async () => [],
        send,
      } as Partial<ConnectorMessaging> as ConnectorMessaging,
      agent: { generateWorkspaceText: generate } as unknown as InboxDependencies["agent"],
      models: {
        // 用户在对话里用的默认模型，不等于允许处理消息的模型。
        getView: async (input?: { selection?: typeof MODEL }) => ({
          preferredSelection: { providerId: "other", modelId: "model-b" },
          ...(input?.selection ? { effectiveSelection: input.selection } : {}),
          providers: [
            {
              providerId: MODEL.providerId,
              models: [
                {
                  modelId: MODEL.modelId,
                  config: {
                    properties: { contextWindow: 128_000 },
                    optionSpecs: {
                      reasoningLevel: { values: ["low"] },
                      maxOutputTokens: { max: 8_000 },
                    },
                  },
                },
              ],
            },
          ],
        }),
      } as unknown as InboxDependencies["models"],
      lookup: null,
      dataDir: join(root, "inbox"),
      broadcast: (channel) => void broadcasts.push(channel),
      logger: { debug: log, info: log, warn: log, error: log },
    });
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "mcode-inbox-privacy-"));
    logs = [];
    broadcasts = [];
    send.mockReset().mockResolvedValue({ state: "sent", messageId: "sent-1" });
    history.mockReset().mockResolvedValue([]);
    generate.mockReset().mockResolvedValue({
      text: '{"text":"可以。","used":[]}',
      finishReason: "stop",
    });
    open();
  });

  afterEach(async () => {
    await inbox.disposeAllAndWait();
    await rm(root, { recursive: true, force: true });
  });

  /** 收下消息，并读完这一段：自动回复和整理都以此为准。 */
  async function receive(...messages: RemoteMessage[]): Promise<InboxItem> {
    await sink.saveMessages(ACCOUNT, { messages, gaps: [] });
    const now = Date.now();
    await sink.completeRange(ACCOUNT, { from: now - 10 * MINUTE, to: now }, null);
    const { items } = await inbox.service.listItems({ view: "open" });
    return inbox.service.getItem({ itemId: items[0]!.id });
  }

  /** 写好草稿，返回用户在确认框里看到的内容。 */
  async function drafted(item: InboxItem): Promise<InboxSendInput> {
    const { draftDetail } = await inbox.service.editDraft({
      itemId: item.id,
      kind: "save",
      draftId: null,
      revision: 0,
      text: "周五下午三点前给您。",
    });
    return {
      requestId: "request-1",
      itemId: item.id,
      draftId: draftDetail!.id,
      draftRevision: draftDetail!.revision,
      text: draftDetail!.text,
      lastMessageId: item.messages.at(-1)!.id,
      contentRevision: item.contentRevision,
    };
  }

  function expectNoSecrets(value: unknown) {
    const text = JSON.stringify(value);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  }

  it("没有指定模型时，收消息、起草和写摘要都不发出请求", async () => {
    const item = await receive(message("m1"));
    await expect(
      inbox.service.editDraft({ itemId: item.id, kind: "write", instruction: null }),
    ).rejects.toThrow("inbox:model-not-selected");
    await expect(
      inbox.service.createDigest({
        conversationId: item.conversation.id,
        from: Date.now() - 60 * MINUTE,
        to: Date.now(),
      }),
    ).rejects.toThrow("inbox:model-not-selected");
    expect((await inbox.service.getOverview()).settings.model).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it("指定模型后只发给它，不带工具；写好草稿也不会自己发出去", async () => {
    const item = await receive(message("m1"));
    await inbox.settings.saveSettings({ model: MODEL });
    await inbox.service.editDraft({ itemId: item.id, kind: "write", instruction: null });
    await vi.waitFor(async () => {
      const { draftDetail } = await inbox.service.getItem({ itemId: item.id });
      expect(draftDetail).toMatchObject({ status: "ready", text: "可以。" });
    });

    for (const [request] of generate.mock.calls) {
      expect(request.selection).toMatchObject(MODEL);
      expect(request.tools ?? []).toEqual([]);
      expect(isPrivateQuerySource(request.querySource)).toBe(true);
      // 用用户的项目目录会借用正在进行的会话，把消息写进那段对话。
      expect(request.workspacePath.startsWith(join(root, "inbox"))).toBe(true);
      expect(request.workspaceIdentity).toBeUndefined();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("同一份草稿并发确认，平台只收到一次", async () => {
    const input = await drafted(await receive(message("m1")));
    const results = await Promise.allSettled([
      inbox.service.confirmSend(input),
      inbox.service.confirmSend(input),
      // 另一个窗口里的确认框，编号不同，内容是同一份。
      inbox.service.confirmSend({ ...input, requestId: "request-2" }),
    ]);
    expect(send).toHaveBeenCalledTimes(1);
    const accepted = results.filter(({ status }) => status === "fulfilled");
    expect(accepted.length).toBeGreaterThan(0);
    await vi.waitFor(async () => {
      expect((await inbox.service.getItem({ itemId: input.itemId })).status).toBe("replied");
    });
  });

  it("不知道有没有发出时停在那里：重启、重复确认、换个编号都不再发", async () => {
    const input = await drafted(await receive(message("m1")));
    send.mockRejectedValue(new Error("连接中断 陈雨桐"));
    expect(await inbox.service.confirmSend(input)).toMatchObject({ status: "unknown" });

    await inbox.disposeAllAndWait();
    open();
    inbox.start();
    expect(await inbox.service.confirmSend(input)).toMatchObject({ status: "unknown" });
    await expect(inbox.service.confirmSend({ ...input, requestId: "request-2" })).rejects.toThrow(
      "inbox:conflict",
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("点了发送之后，平台上的对话已经和确认框里的不一样时不发", async () => {
    const input = await drafted(await receive(message("m1")));
    history.mockResolvedValue([message("m2", { sentAt: Date.now(), text: "先别发" })]);
    expect(await inbox.service.confirmSend(input)).toMatchObject({
      status: "failed",
      issue: { code: "new-messages" },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("没有开启自动回复规则时从不自己发送", async () => {
    await receive(message("m1"));
    const [rule] = await inbox.settings.editRule({
      kind: "save",
      ruleId: null,
      rule: {
        name: "下班后",
        accountId: ACCOUNT.accountId,
        scope: { kind: "all-direct" },
        schedule: { kind: "always" },
        keywords: [],
        text: "已下班，明天回复您。",
        intervalHours: 1,
      },
    });
    await receive(message("m2", { sentAt: Date.now(), conversationId: "direct-2" }));
    // 判断在后台做，等一会儿才能说明没有发。
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(send).not.toHaveBeenCalled();

    await inbox.settings.editRule({
      kind: "enable",
      ruleId: rule!.id,
      revision: rule!.updatedAt,
    });
    await receive(message("m3", { sentAt: Date.now(), conversationId: "direct-3" }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]![1]).toMatchObject({
      conversationId: "direct-3",
      text: "已下班，明天回复您。",
    });
  });

  it("日志、错误和广播里没有正文、人名、会话名", async () => {
    const input = await drafted(await receive(message("m1")));
    send.mockRejectedValue(new Error("平台原文：周五下午 陈雨桐"));
    await inbox.service.confirmSend(input);
    const failure = await inbox.service
      .confirmSend({ ...input, requestId: "request-2" })
      .catch((error: unknown) => error);
    await inbox.settings.saveSettings({ model: MODEL });
    generate.mockRejectedValue(new Error("模型原文：预算表"));
    await inbox.service.editDraft({ itemId: input.itemId, kind: "write", instruction: null });
    await vi.waitFor(() => expect(JSON.stringify(logs)).toContain("模型请求失败"));

    expect(failure).toBeInstanceOf(Error);
    expectNoSecrets([logs, (failure as Error).message, (failure as Error).stack, broadcasts]);
    expect(new Set(broadcasts)).toEqual(new Set(["state:inbox"]));
  });
});
