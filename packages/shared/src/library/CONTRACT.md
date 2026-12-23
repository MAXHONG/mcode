# library-shared

资料库的跨包类型与纯规则层，没有任何 Node 或 DOM 依赖。产品规则见 `docs/library/2026-12-22-library-spec.md`。

不变量：

- 日期统一保存为闭区间 `YYYY-MM-DD`；缺少年份或无法识别时返回 `null`，不猜年份；
- `LibraryError` 的 message 只含错误码和不带正文的补充信息，跨 RPC 后由 `libraryErrorCode` 还原；
- 出处链接只用 ASCII 的站内锚点，编号与 `LibraryTurn.citations` 的 `index` 一致；
- 文件格式只按扩展名初判，解析器仍要核对文件头。
