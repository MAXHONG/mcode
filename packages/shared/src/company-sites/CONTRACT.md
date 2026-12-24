# company-sites-shared

公司网址标签页在界面、服务和 main 之间共用的名称、识别规则和设置结构，没有任何 Node 或 DOM 依赖。产品规则见 `docs/browser-use/2026-12-23-company-sites-spec.md`。

不变量：

- 只识别完全相同的主机名，或 `hostRules.ts` 里写明的上级域名；不按包含关系判断，不跟随跳转。加内置主机名要同时改 spec 第 1 节；
- 飞书域名下的官方主机（登录、授权、开放平台、应用目录、官网）不算公司网址，名单在 `hostRules.ts`。只影响识别链接：导入照样跳过整个域名，标签页里的页面自己跳过去也不拦；
- 官方接口读得到的文档站点用 `isDocumentPlatformUrl` 判断，比公司网址窄：企业智能体网页、登录和开放平台、用户自己保存的网址都不算。它只决定显不显示“AI 阅读”，这一篇读不读得了由文档助手服务说；
- 从 Chrome 导入用 `skipsImport`，比识别链接更宽：钉钉、飞书的整个域名都跳过。不要拿它判断链接是不是公司网址；
- `companySites` 只收 https，去掉用户名和密码，最多 30 个。读设置时丢掉坏条目，写设置时整体拒绝；
- `companySites` 可能是公司内网地址。设置写进日志、反馈打包或交给手机远控之前必须先过 `omitCompanySites`；
- `profile: "company-site"` 只用于界面显示和选择分区，不是安全依据。main 按页面实际所在的分区判断；
- 小窗口的权限询问带 `fromCompanySitePopup`，用 `isCompanySitePopupPrompt` 判断。只有带这个标记的询问才可以自动激活标签页；
- 同一个文档的判断用 `isSameCompanySiteDocument`：来源和路径要一样；钉钉、飞书路径里有文档编号的不看参数和锚点；其他网址的参数对不上，或者 `#/`、`#!/` 开头的路由锚点对不上，就算两个文档，普通锚点不算。宁可多开，不切到别的文档。
