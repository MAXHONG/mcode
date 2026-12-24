# desktop-company-sites

main 里的公司网址分区：装配权限和协议规则、管理弹窗、清除登录，并给其他模块提供判断。产品规则见 `docs/browser-use/2026-12-23-company-sites-spec.md`。

不变量：

- 是不是公司网址页面只看 `isCompanySiteContents(contents)`，也就是页面实际所在的分区。界面传来的 `profile`、标签页 id 和网址都不是依据；
- `browserGuestManager.attachGuest` 拒绝登记这种页面，不建标签页记录、不接调试通道。AI 的 `openTabs`、接管、截图、录像和点击都只查那里的记录。新增能按 `webContents` 找到页面的功能时，也要先用这个判断排除；
- `installCompanySitesSession` 在创建任何窗口之前完成。没有权限规则的分区会自动批准网页的所有请求，所以没装好时 `configureCompanySiteWebview` 一律返回 `blocked`；
- 分区名换个写法（大小写、路径）会用到磁盘上同一份登录，但不是同一个 Session。大小写在这里归一，其他写法由 `desktopWindowChrome` 的分区名单挡住；新增 webview 分区要加进那份名单；
- 页面和它开出的小窗口都没有 preload 和 Node，开启沙箱。小窗口归开它的标签页或登录页所有，那边关闭时一起关；它不是应用窗口，菜单命令和通知要用 `companySitePopupHost` 找到主窗口；
- 连接账号时的官方登录页也在这个分区，显示在登录窗口里，没有标签页。界面第一次打开它时带 `signIn`，`markCompanySiteSignIn` 记下这个页面，之后它要开的新标签页改成小窗口，不通知右侧面板。这个标记不放宽任何限制；登录页和它的小窗口还不能全屏、不能锁住鼠标和键盘（`isCompanySiteSignIn`）：主机名显示在页面外面，全屏会把它盖住；
- 网页脚本能自己要求打开系统浏览器，那里多半登录着用户的账号。所以要这个页面（包括嵌在里面的别的网站）在 5 秒内收到过点击或按键，一次最多打开一个，换了页面就不算；
- 小窗口没有地址栏，标题只写主机名。空白页沿用打开它的网站的来源（`pageHostname`），那个网站能往里面写任何内容；
- 只用来下载的小窗口（从没显示过页面）在用户选好保存位置或取消后关掉。保存窗口挂在它上面，不能一开始下载就关；
- 页面有没保存的内容时由 `leavePrompt.ts` 询问；不处理的话 Electron 会直接取消刷新、后退和点链接，用户看不到任何反应。退出登录已经确认过，不再问；
- 小窗口请求权限时，`promptOnOwnerTab` 先解除它和主窗口的父子关系（子窗口总盖在主窗口上面），把主窗口切到前面，答完再恢复。询问事件带 `fromCompanySitePopup`，界面据此激活所属的标签页；
- 日志只写动作、标签页 id 和错误码。权限日志先过 `withoutOrigin`，崩溃和无响应日志用 `loggableContentsUrl`；
- 网页打不开时 Electron 会把完整网址写进警告，登录页的网址里有授权参数。`keepUrlsOutOfLoadWarnings` 只留下错误码。警告里分不出是哪个分区，所以对所有页面都这样；
- 证书错误不放行，不跟随“忽略证书错误”的设置；
- `clearCompanySites` 会先把打开的页面换成空白页再清除，最后重新打开原来的网址，避免页面把登录信息写回来；
- 遥测 SDK 会给每个新页面注入采集脚本，初始化必须包在 `keepCompanySitesOutOfTelemetry` 里。
