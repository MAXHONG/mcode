import type { ConnectorDescriptor, ConnectorText } from "@mcode/shared";
import { GRANT_SERVICES, type GrantService } from "./tools.js";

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
};

export function grantTitle(service: GrantService): ConnectorText {
  return GRANTS[service].title;
}

export const dingtalkDescriptor: ConnectorDescriptor = {
  id: "dingtalk",
  title: { "zh-CN": "钉钉", "en-US": "DingTalk" },
  icon: "dingtalk",
  capabilities: {
    documents: { listing: "complete", changes: "poll", search: true },
    messages: null,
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
        "钉钉没有“只读”的授权，同意之后权限和你本人一样。Mcode 只读取，不会修改、删除或分享你的文档。",
      "en-US":
        "DingTalk has no read-only permission, so your approval covers everything you can do yourself. Mcode only reads and never edits, deletes or shares your documents.",
    },
    {
      "zh-CN": "别人单独共享给你的文档和钉盘团队文件不会自动列出，需要哪一篇就粘贴它的链接。",
      "en-US":
        "Documents shared with you one by one and team files in DingTalk Drive are not listed automatically. Paste the link of the one you need.",
    },
    {
      "zh-CN": "钉钉可能要求每一项分别同意，这时会依次打开几次授权页面。",
      "en-US":
        "DingTalk may ask you to approve each item separately. If so, the approval page opens several times in a row.",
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
      "zh-CN": "退出登录会删除这台电脑上的登录信息，但不能替你在钉钉撤销授权。",
      "en-US":
        "Signing out deletes the sign-in information on this computer, but cannot revoke your approval in DingTalk.",
    },
  ],
  verified: false,
  grants: GRANT_SERVICES.map((id) => ({
    id,
    ...GRANTS[id],
    feature: "documents",
    required: id === "doc",
  })),
  loginHosts: ["mcp-gw2.dingtalk.com", "login.dingtalk.com"],
  syncIntervalMinutes: 30,
};
