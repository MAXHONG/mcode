import type { AssistantGuide } from "@mcode/shared";

const HELP = "https://www.feishu.cn/hc/zh-CN/articles/";
const CHECKED_ON = "2026-12";

export const FEISHU_GUIDES: readonly AssistantGuide[] = [
  {
    id: "feishu-text-history",
    connector: "feishu",
    kinds: ["text"],
    title: { "zh-CN": "看以前的版本，整篇还原", "en-US": "See and restore an earlier version" },
    steps: [
      {
        "zh-CN": "点文档右上角的“…”，选“历史记录”。需要编辑权限。",
        "en-US": "Click … at the top right, then 历史记录 (History). You need edit access.",
      },
      {
        "zh-CN": "在右侧列表里点开要找回的版本，先看看内容对不对。",
        "en-US": "Open the version you want in the list on the right and check its content.",
      },
      {
        "zh-CN": "点上方的“还原此历史记录”，再点“还原”。这之后别人改的内容也会一起退掉。",
        "en-US":
          "Click 还原此历史记录 (Restore this version), then 还原. Later changes by others are undone too.",
      },
    ],
    url: `${HELP}753686977351`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-sheet-history",
    connector: "feishu",
    kinds: ["sheet"],
    title: {
      "zh-CN": "看表格以前的版本，整张还原",
      "en-US": "See and restore an earlier version of a sheet",
    },
    steps: [
      {
        "zh-CN": "点表格右上角的“…”，选“历史记录”。需要编辑权限。",
        "en-US": "Click … at the top right, then 历史记录 (History). You need edit access.",
      },
      {
        "zh-CN": "在列表里点中一个具体的版本。没有点中时不会出现还原按钮。",
        "en-US": "Select one version in the list. The restore button only appears after that.",
      },
      {
        "zh-CN": "点上方的“还原此版本”。这之后别人改的内容也会一起退掉。",
        "en-US": "Click 还原此版本 (Restore) at the top. Later changes by others are undone too.",
      },
    ],
    url: `${HELP}360049067454`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-table-history",
    connector: "feishu",
    kinds: ["table"],
    title: {
      "zh-CN": "看多维表格以前的版本，整张还原",
      "en-US": "See and restore an earlier version of a Base",
    },
    steps: [
      {
        "zh-CN": "点右上角的“…”，选“历史记录”。开了高级权限的，只有管理员能看到。",
        "en-US":
          "Click … at the top right, then 历史记录 (History). With advanced permissions on, only administrators see it.",
      },
      { "zh-CN": "在列表里选要恢复的版本。", "en-US": "Choose the version you want." },
      {
        "zh-CN": "点上方的“还原此版本”，再点“还原”。这之后别人改的内容也会一起退掉。",
        "en-US": "Click 还原此版本 (Restore), then 还原. Later changes by others are undone too.",
      },
    ],
    url: `${HELP}263286036719`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-permission",
    connector: "feishu",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "只能查看，想要编辑权限", "en-US": "Get edit access" },
    steps: [
      {
        "zh-CN": "打开文档，点右上角的“分享”。",
        "en-US": "Open the document and click 分享 (Share) at the top right.",
      },
      {
        "zh-CN": "点“申请编辑权限”，所有者会收到申请。",
        "en-US": "Click 申请编辑权限 (Request edit access). The owner receives the request.",
      },
      {
        "zh-CN": "对方同意以后，回来再说一次要做什么。",
        "en-US": "Once it is approved, come back and ask again.",
      },
    ],
    url: `${HELP}360049067494`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-comment",
    connector: "feishu",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "写评论、回复评论", "en-US": "Write and reply to comments" },
    steps: [
      {
        "zh-CN": "文档里选中文字，点“评论”；表格和多维表格里右键点格子或记录，选“添加评论”。",
        "en-US":
          "In a document, select text and click 评论 (Comment). In a sheet or Base, right-click and choose 添加评论 (Add comment).",
      },
      {
        "zh-CN": "回复时点开那条评论，在下面的输入框里写，再点“回复”。",
        "en-US": "To reply, open the comment, write in the box below it, then click 回复 (Reply).",
      },
      {
        "zh-CN": "文档的所有者和评论里提到的人会收到通知。",
        "en-US": "The owner and anyone mentioned are notified.",
      },
    ],
    url: `${HELP}360033768533`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-comment-reopen",
    connector: "feishu",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "找回已经解决的评论", "en-US": "Find and reopen resolved comments" },
    steps: [
      {
        "zh-CN": "点右上角的“…”，选“历史评论”。需要编辑权限。",
        "en-US": "Click … at the top right, then 历史评论 (Comment history). You need edit access.",
      },
      {
        "zh-CN": "找到那一条，点右侧的“重新打开”。原文已经删掉的不能恢复。",
        "en-US":
          "Find the comment and click 重新打开 (Reopen). It does not work if the text was deleted.",
      },
    ],
    url: `${HELP}141177326495`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-sheet-filter",
    connector: "feishu",
    kinds: ["sheet"],
    title: {
      "zh-CN": "临时筛选，只有自己看到",
      "en-US": "Filter temporarily, visible only to you",
    },
    steps: [
      {
        "zh-CN": "选中要筛选的区域，点工具栏里的筛选按钮。",
        "en-US": "Select the range and click the filter button in the toolbar.",
      },
      {
        "zh-CN": "点表头上的筛选图标，先打开“筛选结果仅我可见”。",
        "en-US":
          "Click the filter icon in the header and turn on 筛选结果仅我可见 (Only visible to me).",
      },
      {
        "zh-CN": "再勾选要看的值或设置条件。刷新页面后会失效。",
        "en-US": "Choose values or conditions. It is cleared when you refresh the page.",
      },
    ],
    url: `${HELP}360024868694`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-sheet-filter-view",
    connector: "feishu",
    kinds: ["sheet"],
    title: { "zh-CN": "建一个能保存的筛选视图", "en-US": "Create a saved filter view" },
    steps: [
      {
        "zh-CN": "点工具栏里的筛选按钮，选“新建视图以筛选”。需要编辑权限。",
        "en-US":
          "Click the filter button and choose 新建视图以筛选 (New filter view). You need edit access.",
      },
      {
        "zh-CN": "在视图里设置筛选条件，不影响别人看到的表格。",
        "en-US": "Set conditions in the view. Other people's view of the sheet does not change.",
      },
      {
        "zh-CN": "点右上角的保存图标。不保存的话，刷新后就没有了。",
        "en-US": "Click the save icon at the top right, or it disappears after a refresh.",
      },
    ],
    url: `${HELP}360049067640`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-table-filter",
    connector: "feishu",
    kinds: ["table"],
    title: { "zh-CN": "在多维表格里筛选和分组", "en-US": "Filter and group a Base" },
    steps: [
      {
        "zh-CN": "点工具栏里的“筛选”，再点“添加条件”，选字段和值。",
        "en-US":
          "Click 筛选 (Filter), then 添加条件 (Add condition), and choose a field and a value.",
      },
      {
        "zh-CN": "要分组时点工具栏里的“分组”，选字段。",
        "en-US": "To group, click 分组 (Group) and choose a field.",
      },
      {
        "zh-CN": "不点“保存”就只有自己看到；点了以后其他人也会看到。",
        "en-US": "Only you see it until you click 保存 (Save). After that everyone does.",
      },
    ],
    url: `${HELP}360049067904`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-text-unfold",
    connector: "feishu",
    kinds: ["text"],
    title: { "zh-CN": "展开折叠起来的标题", "en-US": "Expand collapsed headings" },
    steps: [
      {
        "zh-CN": "点标题左边的小三角，展开这一节。",
        "en-US": "Click the arrow to the left of a heading to expand it.",
      },
      {
        "zh-CN": "要一次全部展开，按 Ctrl + F（Mac 是 Command + F）打开搜索。",
        "en-US": "To expand everything at once, press Ctrl + F (Command + F on a Mac).",
      },
    ],
    url: `${HELP}178968744708`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-sheet-groups",
    connector: "feishu",
    kinds: ["sheet"],
    title: { "zh-CN": "展开收起来的行和列分组", "en-US": "Expand grouped rows and columns" },
    steps: [
      {
        "zh-CN": "点分组前面的“+”，展开这一组。需要编辑权限。",
        "en-US": "Click + in front of a group to expand it. You need edit access.",
      },
      {
        "zh-CN": "点表格角上的数字，把那一层的分组全部展开。",
        "en-US": "Click a level number in the corner to expand every group at that level.",
      },
    ],
    url: `${HELP}786653931891`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-share",
    connector: "feishu",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "分享给别人看或编辑", "en-US": "Share so others can view or edit" },
    steps: [
      {
        "zh-CN": "点右上角的“分享”。",
        "en-US": "Click 分享 (Share) at the top right.",
      },
      {
        "zh-CN": "在“邀请协作者”输入框里搜索并选中要给的人、群或部门，选阅读、编辑或管理权限。",
        "en-US":
          "Search for the person, group or department under 邀请协作者 (Invite collaborators) and choose view, edit or manage access.",
      },
      {
        "zh-CN": "点“发送”。要不要通知对方，可以在这里选。",
        "en-US": "Click 发送 (Send). You can choose whether to notify them.",
      },
      {
        "zh-CN": "以后要改权限或移除，点分享面板右上角的头像，进“管理协作者”。",
        "en-US":
          "To change or remove access later, click the avatars at the top right of the panel to open 管理协作者 (Manage collaborators).",
      },
    ],
    url: `${HELP}360049067490`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-message",
    connector: "feishu",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "在飞书里发消息", "en-US": "Send a message in Feishu" },
    steps: [
      {
        "zh-CN": "在桌面端搜索栏里输入对方的姓名，在结果里选中他。",
        "en-US": "Type the person's name in the search bar of the desktop app and choose them.",
      },
      {
        "zh-CN": "在消息输入框里写好内容，先看一遍要发给谁、写了什么，再发送。",
        "en-US": "Write your message, check who it goes to and what it says, then send it.",
      },
    ],
    url: `${HELP}967004330274`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "feishu-approval",
    connector: "feishu",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "提交审批", "en-US": "Submit an approval request" },
    steps: [
      {
        "zh-CN": "在桌面端通过工作台或搜索，打开“审批”应用。",
        "en-US": "In the desktop app, open 审批 (Approval) from the Workplace or by searching.",
      },
      {
        "zh-CN": "在“发起申请”页面选要用的申请，按要求填好，再点“提交”。",
        "en-US":
          "Choose a request under 发起申请 (Submit request), fill it in and click 提交 (Submit).",
      },
      {
        "zh-CN": "在“审批中心”的“已发起”列表里看进度。",
        "en-US":
          "Follow its progress in the 已发起 (Submitted) list under 审批中心 (Approval center).",
      },
    ],
    url: `${HELP}102254611657`,
    checkedOn: CHECKED_ON,
  },
];
