# document-assistant-shared

公司文档助手的跨包类型和上限，没有任何 Node 或 DOM 依赖。产品规则见 `docs/document-assistant/2026-12-23-document-assistant-spec.md`。

- `cards.ts`：等用户处理的卡片和提示；`contract.ts`：任务、每一项的进度、结果、逐处清单；`approval.ts`：哪些话算同意（`isApprovalText`）、哪些算“接着做”（`isResumeText`），界面和服务用同一份；`edits.ts`：动作、位置、跳过原因，连接器驱动也用；`workbench.ts`：对话、筛选结果、文档列表和操作的入参。

不变量：

- 任务的状态、数量、位置、例子、危险项都由程序给出。只有 `AssistantMessage.text`（AI 说的）、计划的 `note`、计划项的 `text` 和 `how`、评论计划的 `change`、`reply` 和 `why`、`todos` 的 `text`，以及例子里的 `after`，是 AI 写的，一律按纯文本显示；
- 位置用 `EditSpot` 这样的结构给，不给拼好的句子：界面有两种语言；
- `count`、`matched` 只有在 `exact`、`complete` 为 true 时才能说成“共”；
- `state` 为 `unknown` 表示不知道有没有写进去，任何代码都不能自动再写；
- `declined`（没有打勾）和 `left-out`（用户说不改）是用户的意思，不能说成没做成；
- 同意只由 `AssistantDecision` 表达，带着用户看到的那张卡片的 `digest`；用户另外说话不作废这张卡片，新计划同意以后才换掉原来的（`replaces-plan` 写明还有几处没做）；
- 新的动作要先加进 `EditAction`，再由驱动说明哪些文档能用；不在里面的事做不出来；
- 连接器 id、账号 id 对界面不透明，名称向连接器服务查询，这里不列举产品。
