# library-shared

资料库的跨包类型与纯规则层，没有任何 Node 或 DOM 依赖。产品规则见 `docs/library/2026-12-22-library-spec.md`。

不变量：

- 日期统一保存为闭区间 `YYYY-MM-DD`；缺少年份或无法识别时返回 `null`，不猜年份；
- `LibraryError` 的 message 只含错误码和不带正文的补充信息，跨 RPC 后由 `libraryErrorCode` 还原；
- 出处链接只用 ASCII 的站内锚点，编号与 `LibraryTurn.citations` 的 `index` 一致；
- 文件格式只按扩展名初判，解析器仍要核对文件头；
- `LibraryDocument.remote` 只在 `sourceKind` 为 `connector` 时有值。连接器 id 不透明，名称由界面向连接器服务查询，这里不列举产品；
- `listed` 是只登记了标题，不是失败；`no-access` 是现在没有权限读，内容不参与回答；`detached` 是用户停止了同步，已有的要点仍然可用；
- `source-signed-out`、`source-disabled`、`source-offline`、`source-rate-limited`、`source-quota-exceeded` 是所在平台暂时不可用，恢复后会继续；`source-forbidden`、`source-restricted`、`source-removed`、`source-unsupported` 是这一篇本身读不了；`source-not-authorized` 是账号还没有授权读这一类文档，补授权后恢复；`open-failed` 是平台这次没给出这一篇，会隔一会儿再试；
- `LibraryCoverage` 里每份文档只计入一项，顺序是找不到原文、没有权限、原文有更新、只登记了标题、没整理完整。回答期间才被拒绝的会同时留在原来的一项里。`offlineConnectors` 是连接器 id，按产品计，不是文档数。`incompleteTables` 是这次统计过、但没有读全的表格份数，更早的记录没有这一项；
- `LibraryOriginalView.unread` 是原文没有读全的原因，界面要显示出来；
- 别人起的名字（标题、文件夹、账号）进界面之前用 `plainLabel` 清理。
