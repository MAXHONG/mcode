import type { ConnectorDescriptor, ConnectorGrant } from "@mcode/shared";
import type { FeishuDriverOptions } from "./contract.js";
import { loginHostsOf } from "./endpoints.js";
import type { GrantId } from "./scopes.js";

export function feishuDescriptor(options: FeishuDriverOptions): ConnectorDescriptor {
  return {
    id: "feishu",
    title: { "zh-CN": "飞书", "en-US": "Feishu / Lark" },
    icon: "feishu",
    capabilities: {
      documents: { listing: "complete", changes: "poll", search: true, editing: true },
      messages: {
        receive: "poll",
        pollSeconds: { active: 60, idle: 300 },
        send: {
          notice: {
            "zh-CN":
              "发出后不能从 Mcode 撤回，要到飞书里撤回。飞书可能会注明是通过你的应用发送的。",
            "en-US":
              "Once sent, a message cannot be recalled from Mcode, only in Feishu. Feishu may note that it was sent through your app.",
          },
        },
        agents: false,
      },
    },
    identity: "user",
    approval: {
      "zh-CN": "你在飞书官方页面登录或扫码后自己同意；企业开启了应用审核时，还要等管理员通过。",
      "en-US":
        "You sign in or scan a code on Feishu's official page and approve it yourself. If your organization reviews apps, an administrator must approve it too.",
    },
    limits: {
      "zh-CN": "飞书基础版每月的接口次数有限，由整个企业的自建应用共用；用完后要等到下个月 1 日。",
      "en-US":
        "Feishu's free plan has a monthly API quota shared by every custom app in your organization. Once used up, it resets on the 1st of the next month.",
    },
    notices: [
      {
        "zh-CN":
          "第一次连接要同意两次：先在飞书创建一个只属于你的应用，再授权它做你勾选的事。以后增加勾选的项目也一样。",
        "en-US":
          "The first connection takes two approvals: one creates a Feishu app that belongs only to you, the other lets it do what you ticked. Adding more later works the same way.",
      },
      {
        "zh-CN":
          "只申请你勾选的权限。没有勾选“消息”就不读取消息；没有勾选“发送消息”就不能发。平时只读取文档；勾选了“修改文档”，也要等你同意某一次计划，才按计划修改那几份。",
        "en-US":
          "Only the permissions you tick are requested. Messages are not read unless you tick Messages, and nothing can be sent unless you tick Send messages. Documents are normally only read. Even with Edit documents ticked, only the ones in a plan you have approved are changed, as that plan says.",
      },
      {
        "zh-CN":
          "飞书不提供个人消息的实时推送，新消息要隔 1 到 5 分钟查一次，会用掉一部分接口次数。",
        "en-US":
          "Feishu offers no live delivery of personal messages, so new ones are checked every 1 to 5 minutes, which uses part of the API quota.",
      },
      {
        "zh-CN": "保密群和禁止应用读取的群读不到消息，会在会话列表里注明原因。",
        "en-US":
          "Messages in restricted groups, and in groups that do not let apps read them, cannot be received. The conversation list says why.",
      },
      {
        "zh-CN":
          "有的企业要管理员审核后才能以本人名义发消息、修改文档；审核通过之前，其他功能照常使用。",
        "en-US":
          "Some organizations require an administrator to approve sending messages or editing documents as you. Everything else works in the meantime.",
      },
      {
        "zh-CN":
          "“与我共享”里的文档飞书不提供完整清单，不会自动列出；需要哪一篇，粘贴它的链接加入。",
        "en-US":
          "Feishu offers no complete list of documents shared with you, so they are not listed automatically. Paste a link to add one.",
      },
      {
        "zh-CN":
          "所有者禁止复制或下载的文档不读取正文；旧版文档、思维笔记和幻灯片读不了内容，只登记标题和链接。",
        "en-US":
          "Documents whose owner disabled copying or downloading are not read. Legacy docs, mind notes and slides are listed by title and link only.",
      },
      {
        "zh-CN":
          "电子表格里引用其他表格的单元格和数组公式的结果，飞书不提供，读出来是空的或公式本身。",
        "en-US":
          "Feishu does not provide the results of cells that reference another spreadsheet or of array formulas. They come back empty or as the formula itself.",
      },
      {
        "zh-CN":
          "退出登录会撤销授权，但创建的应用还留在飞书里；不再使用时，可以到飞书开放平台删除。",
        "en-US":
          "Signing out revokes access, but the app you created stays in Feishu. Delete it in the Feishu Open Platform if you no longer need it.",
      },
    ],
    verified: false,
    grants: GRANTS,
    loginHosts: loginHostsOf(options),
    signInInApp: true,
    syncIntervalMinutes: 120,
  };
}

const GRANTS: Array<ConnectorGrant & { id: GrantId }> = [
  {
    id: "documents",
    title: { "zh-CN": "文档", "en-US": "Documents" },
    description: {
      "zh-CN": "读取你有权限查看的知识库、云文档、电子表格、多维表格和文件。",
      "en-US":
        "Read the knowledge bases, docs, sheets, bases and files that you already have permission to view.",
    },
    feature: "documents",
    required: true,
  },
  {
    id: "edit",
    title: { "zh-CN": "修改文档", "en-US": "Edit documents" },
    description: {
      "zh-CN": "以你的名义，按你同意的计划修改文档、电子表格和多维表格。",
      "en-US": "Change docs, sheets and bases as you, following a plan you approve.",
    },
    feature: "edit",
    required: true,
  },
  {
    id: "comments",
    title: { "zh-CN": "评论", "en-US": "Comments" },
    description: {
      "zh-CN": "读取文档和电子表格里的评论，按你同意的计划回复、标成已解决。",
      "en-US":
        "Read comments on docs and sheets, and reply to or resolve them following a plan you approve.",
    },
    feature: "comments",
    required: true,
  },
  {
    id: "messages",
    title: { "zh-CN": "消息", "en-US": "Messages" },
    description: {
      "zh-CN": "读取你的单聊和群聊消息，放进收件箱。",
      "en-US": "Read your direct and group messages and put them in the inbox.",
    },
    feature: "messages",
    required: true,
  },
  {
    id: "send",
    title: { "zh-CN": "发送消息", "en-US": "Send messages" },
    description: {
      "zh-CN": "以你的名义在飞书的单聊和群里发送、回复文字消息。",
      "en-US": "Send and reply with text messages as you in Feishu direct and group chats.",
    },
    feature: "send",
    required: true,
  },
];
