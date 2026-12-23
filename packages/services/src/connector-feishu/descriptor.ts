import type { ConnectorDescriptor } from "@mcode/shared";
import type { FeishuDriverOptions } from "./contract.js";
import { loginHostsOf } from "./endpoints.js";
import { DOCUMENTS_GRANT } from "./scopes.js";

export function feishuDescriptor(options: FeishuDriverOptions): ConnectorDescriptor {
  return {
    id: "feishu",
    title: { "zh-CN": "飞书", "en-US": "Feishu / Lark" },
    icon: "feishu",
    capabilities: {
      documents: { listing: "complete", changes: "poll", search: true },
      messages: null,
    },
    identity: "user",
    approval: {
      "zh-CN": "本人扫码同意；企业开启了应用审核时，还要等管理员通过。",
      "en-US":
        "You approve it by scanning a code. If your organization reviews apps, an administrator must approve it too.",
    },
    limits: {
      "zh-CN": "飞书基础版每月的接口次数有限，由整个企业的自建应用共用；用完后要等到下个月 1 日。",
      "en-US":
        "Feishu's free plan has a monthly API quota shared by every custom app in your organization. Once used up, it resets on the 1st of the next month.",
    },
    notices: [
      {
        "zh-CN":
          "第一次连接要扫两次码：先在飞书创建一个只属于你的应用，再授权它读取你能看到的文档。",
        "en-US":
          "The first connection takes two scans: one creates a Feishu app that belongs only to you, the other lets it read the documents you can see.",
      },
      {
        "zh-CN": "只申请读取文档的权限，不读取消息，也不会修改飞书里的内容。",
        "en-US":
          "Only read access to documents is requested. Messages are not read and nothing in Feishu is changed.",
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
    grants: [
      {
        id: DOCUMENTS_GRANT,
        title: { "zh-CN": "文档", "en-US": "Documents" },
        description: {
          "zh-CN": "读取你有权限查看的知识库、云文档、电子表格、多维表格和文件。",
          "en-US":
            "Read the knowledge bases, docs, sheets, bases and files that you already have permission to view.",
        },
        feature: "documents",
        required: true,
      },
    ],
    loginHosts: loginHostsOf(options),
    syncIntervalMinutes: 120,
  };
}
