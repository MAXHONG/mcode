# document-workbench-frame

公司文档助手工作台的外框：左边文档列表、中间公司网址、右边会话。规则见 `docs/ui/side-pane-full-view.md`“资料库里的完整视图与停靠”和 `docs/document-assistant/2026-12-23-document-assistant-spec.md` 第 3 节。

它在 `company-sites-ui`、`document-workbench-ui`、`side-pane-full-view` 之上，把三边接起来；那三个模块不能引用它，彼此也不因为工作台多出依赖。使用者只有 `App.tsx` 和 `app-shell/`。资料库文档详情里的“AI 阅读”（`LibraryReadButton`）也从这里出，由 `app-shell/` 经 `renderRead` 传给资料库。

不变量：

- 工作台 = 资料库主视图 + 自己名下的完整视图记录（`useDocumentWorkbenchView`）。进出都不改当前对话的完整视图、面板宽度和侧栏开关；侧栏在工作台里另有一个开关，退出后自然恢复；
- 退出总是回到进来之前的页面，不管是点按钮、按快捷键、后退、收起面板，还是关掉最后一个网页；
- 网页区域外面的横向一层（`WorkbenchPaneBody`）一直都在，进出和换布局只增减它的两边。`<webview>` 换父节点会重新加载，网页里没保存的内容会丢；
- 会话只有一个实例，停靠、浮动、圆按钮和单独一个标签之间切换由 `SidePaneFullViewConversationHost` 改定位，这里不重新挂载它；
- 两个入口进同一个工作台，只差会话的样子：`open("read")` 开着，`open("edit")` 先收成圆按钮，不沿用上次退出时的样子。已经在里面时不变；
- 会话停靠时，左边的列表只在最宽一档固定显示（`hasList`），中间一档进抽屉，给网页留够 840；
- 宽度分档按窗口减去侧栏和留白算（`useWorkbenchTier`），不量面板自己，避免侧栏动画期间来回跳；
- 点文档必须在点击里同步打开，否则网页版的小窗口会被浏览器拦截；
- 当前连接没有 `documentAssistantService`、手机远控时，所有入口都不显示；
- 提醒只写数量。系统通知借用任务通知的通道，应用在不在前台由主进程判断；日志不写网址和标题。
