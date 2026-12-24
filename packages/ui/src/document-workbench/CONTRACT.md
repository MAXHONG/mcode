# document-workbench-ui

公司文档助手的文档列表、会话、各种卡片、逐处查看和退回确认。布局遵循 `DESIGN.md`，规则见 `docs/document-assistant/2026-12-23-document-assistant-spec.md` 第 3 节。

`index.ts` 导出这几个名字，参数类型都在 `contract.ts`：

| 导出                        | 类型                               | 谁来用                                            |
| --------------------------- | ---------------------------------- | ------------------------------------------------- |
| `DocumentRail`              | 组件，`DocumentRailProps`          | 桌面外框                                          |
| `DocumentAssistantPane`     | 组件，`DocumentAssistantPaneProps` | 桌面外框，停靠和浮动是同一个实例                  |
| `DocumentWorkbench`         | 组件，`DocumentWorkbenchProps`     | 作为资料库页面的 `workbench`；桌面版传 `page`     |
| `DocumentAiChanges`         | 组件，`DocumentAiChangesProps`     | 资料库文档详情的 `renderAiChanges`                |
| `useAssistantPageChanged`   | `UseAssistantPageChanged`          | 桌面外框，结果传给公司网址标签页                  |
| `useAssistantReminders`     | `UseAssistantReminders`            | `App.tsx`，只调用一次                             |
| `useRememberOpenedDocument` | `UseRememberOpenedDocument`        | 桌面外框，从资料库点“AI 阅读”时记下打开的是哪一篇 |

不变量：

- 任务、计划、结果和对话的唯一所有者是 `document-assistant`；界面只持有正在写的话、勾选（计划里的和“逐处查看”里要退回的）、当前会话和筛选，收到 `state:document-assistant` 后重新读取。广播只到做任务的那个进程的窗口，`handledElsewhere` 为 true 时每 3 秒重读一次；断线时也是，连上后一直重读到手上的任务做完，因为断线期间的广播会丢；
- 没有提问就不读、不发：开场只用 `resolvePage` 认出是哪一篇，三个问题点了才走和打字一样的 `send`。开场写明内容会发给哪个模型，资料库里的另写整理时发给哪个；
- 换了文档就换对话（`usePageThread`）：按网址用 `listThreads({ url })` 找这一篇的对话，没有就开新的；没做完的留着，开场上面有入口回去。从对话里点开它自己用到的文档不算换，正在写的话和点名的文档跟着走；
- 读了多少只用服务给的数字写（`coverageText.ts`）：进度用 `progress`，回答下面用 `AssistantMessage.reading`，不从 AI 的话里取，也不自己加总；`reading` 是 null 的旧回答什么都不写，空数组写“没有读文档”；没有打开的一篇写原因。每条都写明是哪一篇，因为对话标题多半都一样；
- 读不了的每种原因在 `pageNotice.tsx` 里各有一条下一步，不给读网页的办法；公司没有放行的给转发给管理员的话（`BlockedByAdmin`）。平台那边可能已经改了的几种（`CAN_CHANGE`）都给“重试”；
- 输入框超过服务的上限时不截断，写明多了多少，不能发；
- 列表和会话是两个分开摆放的组件，当前会话和正在写的话由本模块自己的 store 共享，不经过外框；没发出去的话只在内存里；刷新或重启后停在没做完的那一段，没有就停在 24 小时内最近的一段；
- 同意只有一条路：用户在卡片上点按钮，或在计划卡片出现时整句只是同意的话（`isApprovalText`，词表在 `@mcode/shared`，服务用同一份），带着卡片的 `digest` 调用 `decide`。单独打勾的项默认不勾，只认勾选，按卡片编号加 `digest` 记（`cardKeyOf`）；点“开始”时没有勾的就是不做，按钮旁边写明是哪几处。打字同意时，有没勾的或有收不回来的（`approvalHint`）就留着计划、提示去点按钮。在补充询问、整篇退回、授权这几种卡片上，这些话也不发送，只提示用按钮选；
- 卡片等着、任务停着时照样能说话：卡片和“接着做”留不留以服务给的 `card`、`state` 为准，界面不自己收走。停住时整句只是“接着做”的，由服务当作点了按钮；
- 会改哪些列、多少处、换掉多少、没打勾的、没做成的和原因，都用程序给的字段写，不靠 AI 的 `text` 和 `note`；结果和退回的提示里只列真的改到的文档，只读过的不列；例子不够 `count` 时要能点开看全部，用 `listChanges({ itemId })`，分批显示、能找；
- 用户打字要退回时，AI 只能建议（`AssistantMessage.undo`），按钮由界面给，点了直接调 `undo`；那次任务后来又动过的，不再给按钮；
- 做完、停住和带表格的回答要让用户看得见：经 `reportFloatingStatus` 的 `details` 交给浮窗展开或弹气泡，规则见 `docs/ui/side-pane-full-view.md`。对话里来了新的一条就对齐到它的开头（`useLatestInView`），用户自己滚过以后不再动；
- `requestId` 在点发送、点退回时生成一次，断线后用同一个；`unknown` 由用户核对后用 `resolveChanges` 说明，任何代码都不自动再做一遍；
- AI 写的字和来自文档的字都是不可信内容，回答又是照着文档写的，不能让它变成能点的网址或会加载的图片。AI 的回答用 `library-ui` 的 `AnswerMarkdown` 显示；用户的话、计划的说明和每项的 `text`、待办、结果都只按纯文本显示。能点的网址只有文档自己的 `url` 和“怎么点”的官方网址；
- 发送之前，网页里的文档先用 `resolvePage` 认出来；几个账号都能打开时先让用户选，再发；
- 网页和任务是两件事：回到没做完的那段、网页却停在别的文档时写“网页现在是另一篇”，任务不变，用户点“也看这篇”才带上；AI 改过以后不自动刷新网页，用户可能正在打字；外框没有给 `onReloadPage`（网页版），或网页里开着的不是这一篇时，结果里写一句请用户自己刷新；
- 授权用 `connectors-ui` 的 `ConnectorSignIn`，`grants` 原样交给登录流程。点“授权并开始”就是同意这份计划：在弹窗里授权好、一项不缺时，用点按钮那一刻的勾选和 `digest` 接着开始；少了一项、中途关掉弹窗，或还有另一个产品没授权的不开始，计划留着，由用户再点；
- 收藏和整理用现有的 `ILibraryService`，“还有几篇没整理”取自它的概况；“加入资料库”用 `IConnectorsService` 的 `browseSources`（`link`）和 `addSources`。这里都不另存一份；
- 带数量的文案用 `counted`，英文单数另写一条 `.one`，中文两条一样；
- 卡片上的按钮和勾选框、文档列表和对话记录里的每一行，都要有看得见的键盘焦点（`cardFocus.ts`），只用在本模块里，不改全局样式；
- 不按产品分支：能做什么由服务给出的数据决定，产品名称来自 `connectors-ui`；
- 当前连接没有 `documentAssistantService` 时（手机远控、旧版服务端）入口都不显示；
- 位置、动作、跳过原因、停住的原因都由界面按语言写成文字，不显示错误码；提醒只写数量；
- 停住的任务不会自动再试，只写什么时候以后可以接着做，不用同步那边“几点会自动再试”的说法；
- 等用户处理的卡片、进度和停住的原因在输入框上面，浮窗收起时也看得见；它们和输入框的高度一起报给浮窗。结果和筛选出来的表格留在对话里。
