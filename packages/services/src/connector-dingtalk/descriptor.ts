import type { ConnectorDescriptor, ConnectorText } from "@mcode/shared";
import { EDIT_GRANT, MESSAGES_GRANT, SEND_GRANT } from "./credentials.js";
import { toolMegabytes } from "./dws/release.js";
import { COMMENTS_SERVICE, GRANT_SERVICES, type GrantService } from "./tools.js";

/** 每项授权对应钉钉的一个服务。说明写给用户看，不写接口名。 */
const GRANTS: Record<GrantService, { title: ConnectorText; description: ConnectorText }> = {
  doc: {
    title: { "zh-CN": "知识库和文档", "en-US": "Knowledge bases and documents" },
    description: {
      "zh-CN": "读取你能看到的目录、钉钉文档和文件（Word、Excel、PDF 等）。",
      "en-US":
        "Read the folders, DingTalk docs and files (Word, Excel, PDF and so on) that you can already see.",
    },
  },
  wiki: {
    title: { "zh-CN": "知识库列表", "en-US": "Knowledge base list" },
    description: {
      "zh-CN": "列出你能看到的知识库供你选择。不授权也可以粘贴知识库链接来添加。",
      "en-US":
        "Show the knowledge bases you can see so that you can pick from them. Without it you can still add one by pasting its link.",
    },
  },
  sheet: {
    title: { "zh-CN": "在线表格", "en-US": "Online spreadsheets" },
    description: {
      "zh-CN": "读取钉钉在线表格的内容。在线表格里的数量统计需要它。",
      "en-US":
        "Read DingTalk online spreadsheets. Counts and totals based on those spreadsheets need it.",
    },
  },
  aitable: {
    title: { "zh-CN": "AI 表格", "en-US": "AI tables" },
    description: {
      "zh-CN":
        "读取钉钉 AI 表格（原多维表）的记录。AI 表格里的数量统计需要它。人员和部门只有编号，看不到名字。",
      "en-US":
        "Read the records in DingTalk AI tables. Counts and totals based on them need it. People and departments appear as IDs, without names.",
    },
  },
  [COMMENTS_SERVICE]: {
    title: { "zh-CN": "文档评论", "en-US": "Document comments" },
    description: {
      "zh-CN":
        "读取钉钉文档和在线表格里的评论，在你同意的计划里回复、标成已解决。AI 表格里的评论不用这一项。",
      "en-US":
        "Read the comments on DingTalk docs and online spreadsheets, and reply to or resolve them as part of a plan you approved. Comments in AI tables do not need it.",
    },
  },
};

/** 第一次连接要的两项：少了知识库列表，列不出有哪些知识库可以同步。 */
const INITIAL: ReadonlySet<GrantService> = new Set(["doc", "wiki"]);

export function grantTitle(service: GrantService): ConnectorText {
  return GRANTS[service].title;
}

/** 开启收消息之前要准备的。官方没有这台电脑的版本时不写，点了会直接说用不了。 */
function messagesSetup(): { setup?: ConnectorText } {
  const size = toolMegabytes();
  if (size === null) return {};
  return {
    setup: {
      "zh-CN": `第一次开启时，会从 npm 官方源下载钉钉官方命令行工具（约 ${size} MB），核对校验值后放在 Mcode 的数据目录里，不会装到系统中。它的权限和你本人一样，Mcode 只用它收消息、读历史，以及发送你同意发送的内容。`,
      "en-US": `The first time, Mcode downloads DingTalk's official command-line tool from the official npm registry (about ${size} MB), checks it against a known checksum and keeps it in the Mcode data folder. Nothing is installed system-wide. The tool can do everything you can; Mcode only uses it to receive messages, read history, and send what you agreed to send.`,
    },
  };
}

export const dingtalkDescriptor: ConnectorDescriptor = {
  id: "dingtalk",
  title: { "zh-CN": "钉钉", "en-US": "DingTalk" },
  icon: "dingtalk",
  capabilities: {
    documents: { listing: "complete", changes: "poll", search: true, editing: true },
    messages: {
      receive: "push",
      pollSeconds: { active: 60, idle: 300 },
      send: {
        notice: {
          "zh-CN": "发出后不能从 Mcode 撤回；会带有 AI 发送标记。",
          "en-US": "Once sent, it cannot be recalled from Mcode, and it carries an AI-sent label.",
        },
      },
      agents: true,
    },
  },
  identity: "user",
  approval: {
    "zh-CN": "你在钉钉官方页面登录后自己同意；企业管理员可以关闭这种连接方式。",
    "en-US":
      "You sign in on DingTalk's official page and approve it yourself. Your organization's administrator can turn this kind of connection off.",
  },
  limits: {
    "zh-CN": "钉钉没有公布次数上限；文档多时第一次同步会慢一些。",
    "en-US":
      "DingTalk has not published a request limit. The first sync takes longer when there are many documents.",
  },
  notices: [
    {
      "zh-CN": "读取文档正文可能会通知组织管理员，也会留下访问记录。",
      "en-US":
        "Reading a document may notify your organization's administrators and leaves an access record.",
    },
    {
      "zh-CN":
        "钉钉没有“只读”的授权，同意之后权限和你本人一样。Mcode 平时只读取；你同意了某一次计划，才按计划修改那几份，不会改权限、分享文档或删除整份文档。",
      "en-US":
        "DingTalk has no read-only permission, so your approval covers everything you can do yourself. Mcode normally only reads. It edits documents only when you approve a plan, and only the ones in that plan. It never changes permissions, shares documents or deletes whole documents.",
    },
    {
      "zh-CN": "别人单独共享给你的文档和钉盘团队文件不会自动列出，需要哪一篇就粘贴它的链接。",
      "en-US":
        "Documents shared with you one by one and team files in DingTalk Drive are not listed automatically. Paste the link of the one you need.",
    },
    {
      "zh-CN": "每一项要分别同意，Mcode 会自动接着打开下一项。",
      "en-US": "Each item needs its own approval. Mcode opens the next one automatically.",
    },
    {
      "zh-CN": "一次连接只对应登录时选的那个组织。",
      "en-US": "Each connection covers only the organization you choose when signing in.",
    },
    {
      "zh-CN":
        "图片、音视频、附件、脑图、白板和演示文稿暂时读不了内容。AI 表格开了高级权限时，只有所有者和管理员能确定读全了。",
      "en-US":
        "The contents of images, audio, video, attachments, mind maps, whiteboards and presentations cannot be read yet. When advanced permissions are on for an AI table, only its owner and managers can be sure that it was read in full.",
    },
    {
      "zh-CN":
        "退出登录会删除这台电脑上保存的授权，并撤销收发消息的登录，但不能替你在钉钉撤销读文档的授权。",
      "en-US":
        "Signing out deletes the authorization saved on this computer and revokes the sign-in for messages, but cannot revoke your approval for documents in DingTalk.",
    },
  ],
  verified: false,
  verifiedNote: {
    "zh-CN":
      "用真实的钉钉账号走通了：登录、逐项授权、列出知识库。还没有用真实账号验证的：同步和读取正文、在线表格和 AI 表格的内容、修改文档、评论、收发消息。",
    "en-US":
      "Confirmed with a real DingTalk account: signing in, approving each item, and listing knowledge bases. Not yet confirmed with a real account: syncing and reading documents, the contents of spreadsheets and AI tables, editing, comments, and messages.",
  },
  grants: [
    ...GRANT_SERVICES.map((id) => ({
      id,
      ...GRANTS[id],
      feature: id === COMMENTS_SERVICE ? ("comments" as const) : ("documents" as const),
      required: id === "doc" || id === COMMENTS_SERVICE,
      ...(INITIAL.has(id) ? { initial: true as const } : {}),
    })),
    {
      id: EDIT_GRANT,
      title: { "zh-CN": "修改文档", "en-US": "Edit documents" },
      description: {
        "zh-CN":
          "在公司文档助手里按你同意的计划修改钉钉文档、在线表格和 AI 表格。不用再去钉钉登录；每次动手之前都会先给你看打算怎么改。",
        "en-US":
          "Let the document assistant edit DingTalk docs, online spreadsheets and AI tables, following a plan you approved. No extra DingTalk sign-in is needed. You always see what is going to change first.",
      },
      feature: "edit",
      required: true,
    },
    {
      id: MESSAGES_GRANT,
      title: { "zh-CN": "消息", "en-US": "Messages" },
      description: {
        "zh-CN":
          "收你在钉钉里的单聊和群消息，放进收件箱；新消息实时提醒，连不上时每 1 到 5 分钟收一次。要单独登录一次，还要公司管理员在“AI安全 - DWS CLI管理”里打开“其他渠道”；没打开时会登录失败，文档不受影响。加密消息只显示有这么一条，对方撤回的消息钉钉不会告诉 Mcode，公司管理员能看到收发消息的调用记录。",
        "en-US":
          "Receive your DingTalk direct and group messages and put them in the inbox, in real time or every 1 to 5 minutes when that is unavailable. It needs a separate sign-in, and your organization's administrator has to turn on “Other channels” under “AI Security - DWS CLI Management”. Until then this sign-in fails; documents are not affected. Encrypted messages only show that there is one, DingTalk does not tell Mcode when someone recalls a message, and your administrator can see a log of what is received and sent.",
      },
      feature: "messages",
      required: true,
      ...messagesSetup(),
    },
    {
      id: SEND_GRANT,
      title: { "zh-CN": "发送消息", "en-US": "Send messages" },
      description: {
        "zh-CN":
          "以你的名义回复消息、向机器人和数字员工提问。和收消息用同一次登录；每次发送前都要你确认，除非你为某个会话设置了自动回复。",
        "en-US":
          "Reply to messages and ask bots and digital employees as you. It uses the same sign-in as receiving messages. You confirm every message before it is sent, unless you turn on automatic replies for a conversation.",
      },
      feature: "send",
      required: true,
    },
  ],
  loginHosts: ["mcp-gw2.dingtalk.com", "login.dingtalk.com"],
  signInInApp: true,
  syncIntervalMinutes: 30,
};
