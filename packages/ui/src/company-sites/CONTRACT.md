# company-sites-ui

公司网址的打开入口、右侧面板标签页、新标签页里的网址列表和设置。产品规则见 `docs/browser-use/2026-12-23-company-sites-spec.md`，布局遵循 `DESIGN.md`。

不变量：

- 标签页是单独一种类型 `company-site`，不是带标记的 `browser`。AI 接管、最近访问、缩略图、最近关闭都只处理 `browser`，不要为了复用把两种合并；
- 页面的 `partition` 只能是 `COMPANY_SITES_PARTITION`。不调用 `browserViewAttachGuest`、`browserViewReportResidency` 和截图；导航用 `browserViewLoadUrl`；
- 资料库和收件箱里的右侧面板只显示公司网址（`app-shell/sidePaneLayout.ts` 的 `showsOnlyCompanySites`），显示哪一个由 `pickCompanySiteTabId` 决定；其他标签属于对话，不能在这两处显示或关掉；
- 标签页状态归 `useAppPanels`，这里只提供打开、查找和更新。标签页挂载后不能卸载重建，换位置也不行，否则正在编辑的内容会丢；
- 只有用户自己的点击和在地址栏里输入的网址走 `useCompanySiteLinks`。AI、插件和终端触发的打开走原来的入口。“是公司网址就走这里，否则走原来的入口”用 `useOpenClickedLink`，不要各写一遍；
- 从没显示过页面的标签页内容变成下载时，由 `useCompanySitePane` 关掉它、回到打开它的标签页并提示。下载通知比加载结果晚到，加载中止时先显示“没有可以显示的页面”，不能等也不能一直转圈；
- 平台有 `clearCompanySites` 才说明主进程支持公司网址，没有时桌面版用系统浏览器打开；
- 网页版的小窗口由隐藏的空白框架打开，网页的 `opener` 只指向这个框架，不能改成由 Mcode 窗口直接打开；也不能切断 `opener`，那样就没法复用。框架必须在点击前建好（`prepareCompanySiteWindow`），否则浏览器默认会拦截。被浏览器拦截时退回新标签页并提示；
- 小窗口里走到了哪个网址读不到（跨站），所以再点同一个文档（`isSameCompanySiteDocument`）只切到前面、不重新加载，免得丢掉正在编辑的内容；网站自己切断 `opener`（COOP）时没法复用，每次都会新开；
- 小窗口（弹窗登录）请求权限时，询问只显示在所属标签页上，由 `usePopupPermissionPrompts` 收下并让标签页显示出来。后台标签页自己的请求不抢前台；
- 保存的网址只在应用设置里。日志只写动作、数量和标签页 id，不写网址、标题和校验错误原文；
- 不加载网站图标：图标会由应用自己的页面去请求，绕开单独的登录分区；
- `links.ts` 单独作为入口，只有 context 和 hook，消息正文、资料库、收件箱和连接页都从这里取，避免循环依赖。
