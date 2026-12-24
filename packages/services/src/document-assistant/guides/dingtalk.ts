import type { AssistantGuide } from "@mcode/shared";

const HELP = "https://help.dingtalk.io/zh/";
const CHECKED_ON = "2026-12";

export const DINGTALK_GUIDES: readonly AssistantGuide[] = [
  {
    id: "dingtalk-history",
    connector: "dingtalk",
    kinds: ["text", "sheet"],
    title: { "zh-CN": "看以前的版本，整篇还原", "en-US": "See and restore an earlier version" },
    steps: [
      {
        "zh-CN": "点右上角的“┇”，选“历史记录”。",
        "en-US": "Click ┇ at the top right, then 历史记录 (History).",
      },
      {
        "zh-CN": "在右侧列表里点开要找回的版本，先看看内容对不对。",
        "en-US": "Open the version you want in the list on the right and check its content.",
      },
      {
        "zh-CN": "点这个版本旁边的“还原”。这之后别人改的内容也会一起退掉。",
        "en-US": "Click 还原 (Restore) next to it. Later changes by other people are undone too.",
      },
    ],
    url: `${HELP}docs/dingtalk-docs/faq/edit-history`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-comment",
    connector: "dingtalk",
    kinds: ["text"],
    title: { "zh-CN": "回复或删除评论", "en-US": "Reply to or delete a comment" },
    steps: [
      {
        "zh-CN": "在文档右侧点开那条评论。",
        "en-US": "Open the comment on the right side of the document.",
      },
      {
        "zh-CN": "点“回复”写内容，对方会在钉钉里收到通知。",
        "en-US": "Click 回复 (Reply) and write. The other person gets a DingTalk notification.",
      },
      {
        "zh-CN": "要删除时点评论右上角的“┇”，选“删除评论”。只能删除自己的。",
        "en-US":
          "To delete, click ┇ on the comment, then 删除评论 (Delete). You can only delete your own.",
      },
    ],
    url: `${HELP}docs/dingtalk-docs/collaboration/inline-comment`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-mention",
    connector: "dingtalk",
    kinds: ["text"],
    title: { "zh-CN": "在文档里 @ 同事", "en-US": "Mention a colleague in a document" },
    steps: [
      {
        "zh-CN": "把光标放到要提到人的地方，输入“@”。",
        "en-US": "Place the cursor where you want the mention and type @.",
      },
      { "zh-CN": "在弹出的通讯录里选人。", "en-US": "Pick the person from the contact list." },
      {
        "zh-CN": "要通知对方，就在弹窗里点“发送”。",
        "en-US": "To notify them, click 发送 (Send) in the prompt.",
      },
    ],
    url: `${HELP}docs/dingtalk-docs/dingtalk-link/mention`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-sheet-filter",
    connector: "dingtalk",
    kinds: ["sheet"],
    title: {
      "zh-CN": "自己筛选，不影响别人",
      "en-US": "Filter for yourself without affecting others",
    },
    steps: [
      { "zh-CN": "选中要筛选的区域。", "en-US": "Select the range you want to filter." },
      {
        "zh-CN": "点工具栏“筛选”旁边的下拉箭头，选“新建筛选视图”。只有查看权限也能用。",
        "en-US":
          "Click the arrow next to 筛选 (Filter) and choose 新建筛选视图 (New filter view). View access is enough.",
      },
      {
        "zh-CN": "点表头上的筛选按钮，勾选要看的值或设置条件。",
        "en-US": "Use the filter buttons in the header row to choose values or conditions.",
      },
    ],
    url: `${HELP}docs/sheets/edit/filter-data`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-sheet-sort",
    connector: "dingtalk",
    kinds: ["sheet"],
    title: { "zh-CN": "给表格排序", "en-US": "Sort a sheet" },
    steps: [
      { "zh-CN": "选中要排序的区域。", "en-US": "Select the range you want to sort." },
      {
        "zh-CN": "点工具栏里的“排序”，在下拉菜单里选顺序，或选“自定义排序”。",
        "en-US":
          "Click 排序 (Sort) in the toolbar and choose an order, or 自定义排序 (Custom sort).",
      },
      {
        "zh-CN": "排序会真的调换行，其他人看到的顺序也会变。",
        "en-US": "Sorting really moves the rows, so everyone sees the new order.",
      },
    ],
    url: `${HELP}docs/sheets/edit/sort-data`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-sheet-comment",
    connector: "dingtalk",
    kinds: ["sheet"],
    title: {
      "zh-CN": "查看表格里的评论，找回已解决的",
      "en-US": "See sheet comments and reopen resolved ones",
    },
    steps: [
      {
        "zh-CN": "点工具栏里的“评论”，选“查看所有评论”。",
        "en-US": "Click 评论 (Comment) in the toolbar, then 查看所有评论 (View all).",
      },
      {
        "zh-CN": "右侧会列出这张工作表的全部评论，包括已解决的。",
        "en-US":
          "The panel on the right lists all comments in this sheet, including resolved ones.",
      },
      {
        "zh-CN": "已解决的可以恢复，恢复后接着讨论。",
        "en-US": "A resolved comment can be reopened to continue the discussion.",
      },
    ],
    url: `${HELP}docs/sheets/edit/cell-comment`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-sheet-hidden-rows",
    connector: "dingtalk",
    kinds: ["sheet"],
    title: { "zh-CN": "隐藏的行和列怎么显示出来", "en-US": "Show hidden rows and columns" },
    steps: [
      {
        "zh-CN": "找到行号或列标不连续的地方，那里有一个小图标。",
        "en-US": "Find the small icon where row numbers or column letters skip.",
      },
      {
        "zh-CN": "点一下这个图标，隐藏的行或列就会显示出来。",
        "en-US": "Click it to show the hidden rows or columns.",
      },
    ],
    url: `${HELP}docs/sheets/edit/edit-row-column`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-sheet-locked",
    connector: "dingtalk",
    kinds: ["sheet"],
    title: { "zh-CN": "格子被锁定了，改不了", "en-US": "A cell is locked and cannot be edited" },
    steps: [
      {
        "zh-CN": "锁定的区域只有指定的人能改，请找文档的所有者或管理员。",
        "en-US":
          "Only selected people can edit a locked range. Ask the document owner or an administrator.",
      },
      {
        "zh-CN": "请对方在工具栏点“更多”→“锁定”→“锁定单元格”，把你加进可以编辑的人里。",
        "en-US":
          "They open 更多 (More) → 锁定 (Lock) → 锁定单元格 (Lock cells) and add you as an editor.",
      },
    ],
    url: `${HELP}docs/sheets/data-security-lock`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-table-filter",
    connector: "dingtalk",
    kinds: ["table"],
    title: { "zh-CN": "在 AI 表格里筛选", "en-US": "Filter an AI table" },
    steps: [
      {
        "zh-CN": "点视图上方工具栏里的“筛选”。",
        "en-US": "Click 筛选 (Filter) in the toolbar above the view.",
      },
      {
        "zh-CN": "点“添加筛选条件”，选字段和条件。",
        "en-US": "Click 添加筛选条件 (Add condition) and choose a field and a condition.",
      },
      {
        "zh-CN": "公共视图不保存时只是临时生效；保存以后其他人也会看到。",
        "en-US": "In a shared view it is temporary until saved. Once saved, everyone sees it.",
      },
    ],
    url: `${HELP}aitable/basic-operations/filters-and-filter-groups`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-table-group",
    connector: "dingtalk",
    kinds: ["table"],
    title: {
      "zh-CN": "在 AI 表格里分组、展开分组",
      "en-US": "Group an AI table and expand groups",
    },
    steps: [
      {
        "zh-CN": "点视图上方工具栏里的“分组”，再点“添加分组条件”，选字段和顺序。",
        "en-US":
          "Click 分组 (Group) above the view, then 添加分组条件 (Add), and choose a field and an order.",
      },
      {
        "zh-CN": "要全部展开或收起时，在同一个窗口里点“展开所有”或“折叠所有”。",
        "en-US":
          "To open or close all groups, use 展开所有 (Expand all) or 折叠所有 (Collapse all) in the same window.",
      },
    ],
    url: `${HELP}aitable/basic-operations/grouping`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-table-history",
    connector: "dingtalk",
    kinds: ["table"],
    title: {
      "zh-CN": "从 AI 表格的历史里找回内容",
      "en-US": "Recover content from AI table history",
    },
    steps: [
      {
        "zh-CN": "点右上角的保存状态，打开整张表的历史记录。",
        "en-US": "Click the save status at the top right to open the history.",
      },
      {
        "zh-CN": "在右侧选一个版本，勾选要找回的记录，右键选“复制”。",
        "en-US":
          "Pick a version on the right, tick the records, right-click and choose 复制 (Copy).",
      },
      {
        "zh-CN": "回到编辑界面粘贴。AI 表格不能一键还原，只能这样复制回来。",
        "en-US": "Go back and paste. AI tables have no one-click restore.",
      },
    ],
    url: `${HELP}aitable/basic-operations/history`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-permission",
    connector: "dingtalk",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "只能查看，想要编辑权限", "en-US": "Get edit access" },
    steps: [
      {
        "zh-CN": "请文档的管理者打开文档，点“分享”。",
        "en-US": "Ask someone who manages the document to open it and click 分享 (Share).",
      },
      {
        "zh-CN": "请他在“邀请协作者”里搜索你的名字，给你编辑权限。",
        "en-US":
          "They search for you under 邀请协作者 (Invite collaborators) and give you edit access.",
      },
    ],
    url: `${HELP}docs/admin-guide/permission-overview`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-copy-blocked",
    connector: "dingtalk",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "文档不允许复制或下载", "en-US": "Copying or downloading is not allowed" },
    steps: [
      {
        "zh-CN": "这是文档或知识库的管理员设置的，有查看权限也一样。",
        "en-US":
          "An administrator of the document or its library set this. It applies even with view access.",
      },
      {
        "zh-CN": "需要时请联系管理员，在“权限配置”里修改。",
        "en-US": "Ask them to change it under 权限配置 (Permission settings) if you need it.",
      },
    ],
    url: `${HELP}docs/dingtalk-docs/faq/cannot-copy-download-print`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-share",
    connector: "dingtalk",
    kinds: ["text", "sheet"],
    title: { "zh-CN": "分享给别人看或编辑", "en-US": "Share so others can view or edit" },
    steps: [
      {
        "zh-CN": "点文档里的“分享”，在“邀请协作者”搜索框里找到要给的人、群或部门，加为协作者。",
        "en-US":
          "Click 分享 (Share), then find the person, group or department under 邀请协作者 (Invite collaborators) and add them.",
      },
      {
        "zh-CN": "要改权限时，在“更多”里打开“权限管理”，在“所有协作者”列表里改成可编辑或可查看。",
        "en-US":
          "To change access, open 更多 (More) > 权限管理 (Permissions) and set it in the 所有协作者 (All collaborators) list.",
      },
    ],
    url: `${HELP}docs/dingtalk-docs/collaboration/invite-collaborators`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-message",
    connector: "dingtalk",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "在钉钉里发消息", "en-US": "Send a message in DingTalk" },
    steps: [
      {
        "zh-CN": "点桌面端顶部的搜索框，输入对方的姓名，在结果里选中他。",
        "en-US":
          "Click the search box at the top of the desktop app, type the person's name and choose them.",
      },
      {
        "zh-CN": "在输入框里写好内容，先看一遍要发给谁、写了什么。",
        "en-US": "Write your message and check who it goes to and what it says.",
      },
      {
        "zh-CN": "点“发送”。",
        "en-US": "Click 发送 (Send).",
      },
    ],
    url: `${HELP}im/chats-direct-message`,
    checkedOn: CHECKED_ON,
  },
  {
    id: "dingtalk-approval",
    connector: "dingtalk",
    kinds: ["text", "sheet", "table"],
    title: { "zh-CN": "提交审批", "en-US": "Submit an approval request" },
    steps: [
      {
        "zh-CN": "在“工作台”里打开“OA审批”，找到要用的审批表单。",
        "en-US": "Open OA审批 (OA Approval) in 工作台 (Workplace) and find the form you need.",
      },
      {
        "zh-CN": "填好表单，必填的都要填，再点发起。",
        "en-US": "Fill in the form, including every required field, and submit it.",
      },
      {
        "zh-CN": "在“OA审批”的“我发起的”里看进度。",
        "en-US": "Follow its progress under 我发起的 (Submitted by me) in OA审批.",
      },
    ],
    url: `${HELP}approval/initiator-guide`,
    checkedOn: CHECKED_ON,
  },
];
