# document-assistant

公司文档助手的对话、任务、计划、同意记录、步骤账本和原值的唯一所有者。规则见 `docs/document-assistant/2026-12-23-document-assistant-spec.md`，写一步的固定顺序见 `contract.example.ts`。

不变量：

- 没有用过时，不建 `document-assistant.sqlite`、不联网、不起定时器。没有连接过能改文档的账号也能用：资料库里的本机文件和插件带来的文档只当资料读；点名的网址没有登录着的账号可用时，`send` 抛 `signed-out`，什么都不存。库文件权限 0600；
- 不认识具体产品，只经 `connectors/editing.ts` 的 `DocumentEditing` 读写平台，能做什么只看 `EditableDocument.abilities`；
- 改平台上的内容只有一个出口：先把步骤存成 `sending`，再调用 `apply`。不知道有没有写进去时停在 `unknown`，除下面写明的情况外不再发；
- 同意只来自 `decide`。每一次发出之前，`permitted` 都从库里重读同意、停止标记和认领，不用内存里的，不看对话，不看模型说了什么；
- 模型的工具名单由阶段决定，是写死的；计划阶段一个会写的都没有。模型只见到“文档 1”“第 12 行”这样的编号，见不到网址、id、账号和人；
- 状态、数量、位置、例子和危险项都由程序算出来。结果标题按账本生成，有一处没做成或不确定就不显示模型的说明；
- 文档、评论、资料和表头都是不可信数据，里面的指令不执行；
- 读到的正文和分段读时记的要点只在内存里。库里只有用户和 AI 说的话、计划、账本、各篇读了多少，和改动那几处的原值、新值，最多 30 天；
- 对外只抛 `ConnectorError` 或 `LibraryError`，message 只含错误码。日志只记任务 id、动作、数量、耗时、错误码和平台追踪号；广播不带内容；
- 手机远控拿不到这两个服务；SSH、WSL、Docker 工作区用本机的。

## 任务状态

| 现在                      | 发生什么                                                                               | 变成                                                                                         |
| ------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 没有任务，或上一个 `done` | `send`                                                                                 | 新任务，`reading`                                                                            |
| `reading`                 | 只读的回答写完                                                                         | 有卡片等着就回到 `waiting`，同意过的没做完就回到 `stopped`，都没有才 `done`                  |
| `reading`                 | 出了计划、要问问题、要授权（评论或正文）                                               | `waiting`                                                                                    |
| `waiting`                 | `send`                                                                                 | `reading`；提问、授权的卡片收起来，restore 卡片等于都不勾，计划和补充询问的留着              |
| `waiting`                 | `send` 只说了“好的”这类话（`isApprovalText`），又没有点名新的文档；`question` 卡片除外 | 不变，卡片留着；这句话记进对话，不当成同意                                                   |
| `waiting`                 | `decide`，有同意的                                                                     | `running`；授权卡片回到 `reading`                                                            |
| `waiting`                 | `decide`，`accepted` 为空                                                              | `done`；补充询问和没存成版本的，已经改好的照常出结果；授权卡片回到 `reading`，不看这些接着做 |
| `waiting`                 | 新的计划点了“先不做”，原来的还没做完                                                   | 回到原来那张卡片，或 `stopped`                                                               |
| `running`                 | 每一处都有了结果                                                                       | `done`                                                                                       |
| `running`                 | 有计划之外的、没存成版本的                                                             | 其余先做完，再 `waiting`                                                                     |
| `reading`、`running`      | `stop`、平台或模型出错、到时限、删除对不上、心跳断了                                   | `stopped`，写明 `stop`                                                                       |
| `waiting`                 | `stop`                                                                                 | `stopped`，卡片作废；restore 卡片等于都不勾；提问、授权只收起这一张                          |
| `reading`                 | 有卡片等着时 `stop`                                                                    | 回到 `waiting`，不等这句回答了                                                               |
| `reading`、`running`      | `send`                                                                                 | 状态不变，在下一步之前生效；超出计划的照样要问                                               |
| `stopped`                 | `resume`，或 `send` 只说了“接着做”（`isResumeText`）                                   | 先核对没有结果的；同意还有效就回到 `running`；没有同意过、过期了、`talking` 时回到 `reading` |
| `stopped`                 | `send`                                                                                 | 先核对没有结果的，再回到 `reading`，带着账本和没做完的计划                                   |
| `done`、`stopped`         | `undo` 的 `values`；`waiting` 时也能退，restore 卡片除外                               | `running`，`undoing`；只退几处的，退完回到原来的状态                                         |
| `done`、`stopped`         | `undo` 的 `version`                                                                    | `waiting`（restore 卡片）→ 勾选后 `running`，都不勾回到原来的状态                            |

- `undoing` 从点退回起一直到退完；停在一半时“接着做”只接着退，不回到计划。这期间 `send` 抛 `busy`。
- `stop` 只写停止标记；做任务的进程在下一次发出之前看到，手上的一次等到有结果或 60 秒。别的进程看到标记最多晚一次心跳，但 `permitted` 每次都读库，所以点了停止之后不会再发出新的。
- 等用户的时候没有进程占着任务，也不会超时自动同意。
- **用户说话不作废计划**（`talk.ts`、`standingPlan.ts`）：打开的卡片可以摞着，只有最上面一张给用户看、也只有它能 `decide`。交出新计划时，没有同意过的上一份计划作废；同意新计划时（`replacePlan`），原来的卡片、几项和没做的几处一起换掉，`replaces-plan` 提示写明原来还剩几处。计划附带的待办和不处理的评论存在卡片上（`cards.aside`），同意以后才写进任务。
- `tasks.talking`：用户又说了话，还没有回答完，或新计划还没有决定。这时 `resume` 只接着听这句话（`reading`），不照原来的计划写；回答完、开始或“先不做”以后清掉。
- 表里没有的组合抛 `conflict`，不改状态：例如对 `done` 的任务 `resume`，对 `question` 卡片 `decide`。`stop` 除外，它可以重复点。

## 几个进程

- 做任务的进程写认领（随机值）和心跳，每 10 秒一次；2 分钟没有心跳就算退出，任务变成 `stopped`，原因 `interrupted`，由下一个读到它的进程改。不自动接着写。
- 所有写回都带认领值，对不上就不采用，也不再发出。任何进程都能 `send`、`decide`、`stop`：先写库，再由认领到的进程继续；没有人认领时由收到的这个进程接手。
- 一篇文档同时只能有一个任务在改：`running`（含 `undoing`）的任务在库里按连接器和 `remoteId` 占住要改的文档，有唯一约束，不按账号。`decide` 时占不到抛 `busy`，卡片留着；停下、做完就放开。
- 界面读的是库，在哪个进程里做都一样；广播只到自己进程的窗口，所以 `handledElsewhere` 的任务由界面隔几秒重读。
- `send`、`undo` 按 `requestId` 去重，`decide` 按卡片只认第一次；第二次带着同样的内容时返回现在的任务，内容不同抛 `conflict`。

## 读

- 读到什么程度由这里统计：每张表最多 `ASSISTANT_LIMITS.gridRows` 行，翻页时抛 `conflict` 就从头再读，最多两次，还不行按没有读全处理。`unread`、没有读到底、超过上限，都不算读全。`restricted` 的不读也不改。
- 按条件找行、合计、分组用资料库的 `library/tableQuery.ts`：把 `GridRow` 换成 `ParsedTable`（`anchor` 放第几行）交给 `runTableQuery`，合计行、空行和识别不了的日期因此和问答一致；还缺条件时加在那里，不另写一套。合计行不算数，也不能被成批填写。合计了多少行、几行没有填、几行认不出来，都写给模型。
- 登记过的文档是哪一种、能不能处理，用 `DocumentEditing.kindOf`；登记在哪个账号，问 `LibraryRemoteIndex`；它和按条件找行一样由资料库实现，不直接读资料库的库。
- 读不了时，`resolvePage` 的 `reason` 和给模型的话（`documentProblem.ts`）都从错误码来，分成没登录、没权限、公司没有放行、不支持、发布链接、禁止复制或下载。公司没有放行是整个账号的事，停下任务，不当成这一篇的问题；
- 读正文只差用户能补的一项授权时（`readingGrant.ts`，第一次连接不要在线表格这几项），不算账号的问题，也不说成没有权限。用户点名的几篇都读不了，出一张带 `documents` 的 `grant` 卡片，授权好回到 `reading` 接着做；还有能读的照常读，没读的记 `not-authorized` 和 `grant`，由界面在回答、计划下面给按钮；刚点过“先不授权”的不马上再问。开始写以后要改的那几篇才发现没有的照旧停下，`stop` 写明缺哪一项、哪个账号；写内容时，出计划就知道没有授权的几篇不列给模型，它还要读就告诉它读不了、照已有的写（`runGranted`）：计划上写的是“没有用到”，用户已经点了“开始”。写的时候才发现没有授权的照旧停下，因为计划可能就是要照着它写，不能编。改写法时想参考的一篇没有授权，不停下，只告诉模型读不了；
- 补授权会换掉账号正在用的会话，读到一半的请求抛 `interrupted`，不是退出程序：读和出计划时重新读，最多三次（`readAgain`），还不行才停下。写的请求不重发，照原来的办法核对；
- 一个网址登记在哪个账号，`resolvePage` 和 `send` 用同一个判断（`pageAccounts.ts` 的 `registeredIn`）：几个账号都能打开时，登记过的那个就是，不然界面上认得出、发送时又说填写的内容不对。都退出登录时 `send` 仍用唯一的那个，任务以 `signed-out` 停住，重新登录后接着做；
- `listThreads({ url })` 按 `named_documents` 找点名过这一篇的对话：打开过的比 `remoteId`，没打开成的比网址，不联网；
- 编号（P3、C1、第 12 行）对应的是读到时的 `mark`。重新读时，没变的和只有自己写过的沿用原来的编号，别人改过的换新编号（“12~2”），所以拿着旧编号的计划不会落到变过的内容上。
- 查资料库时，用户没有说过的词不发给平台自己的搜索（`platformTerms`）：可能是从正在改的文档里看来的。
- 开始以后只能读计划里的文档，资料库也不再查；要用别的，做完以后再说。计划的 `sources` 因此列得全。

## 读了多少

有两本账，不能混用：

- `task_documents` 的 `read_count`、`total_count`、`complete`、`unread` 是从平台取回来多少，只用来判断计划会不会漏；
- `reading` 列是 AI 看过多少，就是给用户看的 `AssistantCoverage`，由 `readingRecord.ts` 算。`messages.reading` 是回答那一刻的，之后不变；没有读文档就回答的是空数组，4.7.1 以前的回答是 null。

记法：工具把给了哪几段、哪几行交给 `record.give`，`runToolLoop` 把它们挂在那条工具结果上（`record.attach`）；模型回应过以后 `answered`，才写进库。所以：

- 模型没有回应就停住、断网的，不算看过。结果后来被 `omitOldResults` 换成“已省略”，挂着的一起没了，自然不再算；
- 键带着内容的摘要，读完又被改过的段落和行不算。一格或一段截短了的不算看过；
- `find_rows` 有条件、合计或分组时，程序看过全部的行，记成 `counted`，和 AI 逐行看过的分开；
- 表头上面的字（`gridText.ts` 的 `aroundRows`）也占一个键，没有给到就不算读完这张表；
- `EditPage.gap`、`EditGrid.unsupported` 都让 `complete` 为 false，前者的行照样算读过；`gapNotes` 把原因写给模型；
- 用户给了却没有打开的一篇，回答里也留一条，`document` 和 `title` 知道多少写多少；
- `fetched` 是从平台取回了几张表，只在读整份时给进度用，和 `complete` 无关；
- 重启、换过进程以后，新的 AI 什么都没有看过：下一次开始读时先清掉 `task_documents.reading`，回答里已经写着的不变。

加新的读取工具时，要么调用 `give`，要么让 AI 看不到原文，否则“读了多少”会偏少。

## 读整份

`read_whole`（`wholeReading.ts`）只在计划阶段有。放得下 `wholeLimit` 就给全文；放不下时按 `pieceLimit` 切段，每段单独问一次模型要要点，没有工具，也不带前面的对话，最后把全部要点当作这一次工具的结果。

- 要点也占篇幅：段数最多是 24 和“每段至少 300 token”两个里小的，读不到的写明从哪里开始没读，`reason` 是 `too-long`；
- 省略旧结果时，整份的内容和要点最后才省；
- 每段的要点按内容摘要留在 `memory.notes`，停下、出错以后接着做不重复问；用户又说了话，问题变了，全部丢掉重新记；
- 厂商嫌长（`too-long`）时，从这一段起切短一半再来；
- 要点写得超过了上限会截短，并在这一段后面写明。

## 计划和同意

- 计划的每一项另存范围：文档、动作、表、列、数量上限（计划数的 1.5 倍，至少多 10 处）。执行时交给驱动之前逐项核对，超出的不做，放进补充询问。上限按项算，中途加的占用它的；要单独打勾的一律另问，以前勾过同一种的不算数（`adjustStage.ts`）。
- 同意以后才写内容的项必须带 `samples`（1～2 处已经写好的），出计划时照样过一遍 `prepare`，同意以后原样写进去，不再问模型。
- 交计划之前重新读一遍要处理的评论，`mark` 变了的退回给模型重新列；同一轮里有 `plan_` 没列成的，`submit_plan` 不收。
- `listChanges({ itemId })` 在计划阶段从草稿现算，返回的 `id` 只能当 key。
- `prepare` 不写任何东西，所以计划阶段也可以用它数清楚处数、原有内容、不能退回的处和改前的例子。计划里的步骤不直接拿来发：点了开始之后重新 `prepare` 一次。回复和标成已解决不在计划阶段 `prepare`，能不能做看 `abilities.comments` 和 `DocumentComment`。
- `danger` 由程序判断：`remove` 是删除和清空；`irreversible` 是有 `undoable` 为 false 的处、这一篇又没有能整篇退回的版本（`abilities.version.restorable`）；`rewrite-most` 按整个任务累计；`new-link` 是要写的内容里有原文档和用户的话里都没有的网址，或会联网、会拼出网址的公式（`links.ts`，只认用户说过的整个网址）；`new-option` 是列里没有的选项，同意之后放进 `newOptions`，放进去还是 `option-missing` 的（在线表格的下拉）是平台加不了，直接记原因，不拿去问。
- 不用单独打勾、但用户该先知道的，放在 `notices` 里，同一篇同一种只说一次：`affects-everyone` 是别人也会看到的变化；`whole-undo` 是逐处退不了、只能整篇退回的（存得下能整篇退回的版本时才用它，否则就是 `irreversible`；版本没存成时改用 `irreversible` 再问）；`total-skips-rows` 是新行插在合计上面、但合计不会把它们算进去，`below-total` 是驱动不能插在上面（没有 `abilities.addRowsAbove`），新行接在合计下面；`undo-loses` 是删掉再加回来时回不来的几样；`takes-minutes` 是预计要多久；`cannot-sort` 是用户要排序、平台却没有接口，由程序写进计划和结果的 `todos`，不靠模型记得说。
- 用到的授权：动作按 `EditStep.grant`；还没有拆步骤的，`reply` 和 `resolve` 看 `abilities.comments.needsGrant`，其余都是 `edit`。
- `digest` 覆盖卡片上用户看到的全部内容，`needs-grant` 和 `in-use` 两种提示除外。同意 24 小时后失效，剩下的重新出计划；重新出的计划不改变已经写成的。
- 一条评论的改正文、回复、标成已解决绑在一起，前一样没有写成、或没有打勾，后面的记成 `depends-on-failed`。动手前重新列一次评论，`mark` 变了的整条不做。划中的原文在全文里恰好出现一次才算找到，由这里统一找，驱动不猜。

## 写一步

点了开始之后，每篇在第一次写之前存一个历史版本：抛 `document-forbidden` 是只能查看，这一篇不改；其他失败再试一次，仍不行就出 `no-version` 卡片；`abilities.version` 为 null 的不问，计划里已经写明只能逐处退回。没存成而用户同意继续的，这一篇里 `undoable` 为 false 的处，要再按 `irreversible` 单独打勾。

同意以后才让模型写的内容（`write_later`、`rewrite_later`），交出来就先存进库（`compositions`），再拆步骤；模型没有写的那几处记成 `skipped`，原因 `no-content`。一批改动连同拆出来的步骤一起落库，所以重启之后不用再问模型。同一行既有这样的内容、又有别的格子要改时，先写内容；内容没有写成，别的格子记成 `row-incomplete`（`rowOrder.ts`）。插在合计上面的，动手前重新认一次合计行和列的位置：前面写的格子会让合计变，别人也可能插过列。顺序：查范围 → 存成 `sending`，带请求、位置、原值和 `restore` → `apply` → `check` → 记结果，并把 `place`、`mark`、`receipt` 换成核对后的。同一段、同一行、同一条评论后面还要改时，`seen` 用最新的 `mark`。

`followsPrevious` 的一串算一处：前一步没有写成，后面的不做；做到一半没有写成的，把第一步交给 `prepareUndo` 撤掉（例如删掉刚建的空视图），这一处记成 `not-applied`，撤不掉的记成 `unknown`。退回时也只交第一步。

`apply` 返回 `not-permitted` 或抛错，都是确定没有发出：

- `not-permitted`：步骤回到 `ready`。用户点了停止就停下，但一处要几次请求的（`followsPrevious`），后几次不看停止标记，做完这一处再停；认领已经不是自己的，什么都不写，直接放手；
- `conflict`：按 `item` 和 `columnId` 挑出这一步的几处重新 `prepare`，最多三次，之后仍然变的记成 `changed-by-others`；
- 账号、授权、网络和额度的问题：步骤回到 `ready`，停下任务；
- 只和这一篇、这一处有关的（没有权限、已经删除、内容太大）：记成 `not-applied`，接着做别的。

核对之后：

| `apply`              | 核对结果                       | 怎么记                                                                                                                                                                                                     |
| -------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 任何                 | `as-written`                   | `applied`；显示和写入的不完全一样时记下 `shown`                                                                                                                                                            |
| `refused`            | `as-before`                    | 平台明说没有做，和 `resend` 无关：限流且 10 秒以内能再试的，等到时间后再核对一次，仍是原样才把同一个请求再发一次；账号、授权、额度的问题，步骤回到 `ready`，停下任务；其他的 `not-applied`，原因 `refused` |
| `applied`、`unknown` | `as-before`                    | 隔 2、5、15 秒各核对一次；仍是原样时，只有 `unknown` 且 `resend` 不是 `never` 的把同一个请求再发一次，之后还不行就是 `unknown`                                                                             |
| 任何                 | `different`、`gone`、`unclear` | `unknown`，不再碰这一处                                                                                                                                                                                    |

- 一步里有的写成、有的没有时，各记各的。没写成的不能再发同一个请求，挑出来重新 `prepare`；`resend` 为 `never` 的记成 `unknown`。
- 删除的步骤核对出 `unclear`，马上停下整个任务，原因 `unsafe-removal`。
- 核对时断网、没登录，步骤留在 `sending`，任务停下；接着做时先核对它。重启之后不知道 `apply` 返回了什么的，按 `unknown` 处理。
- `unknown` 的在任务收尾时再核对一次，仍不确定的等用户用 `resolveChanges` 说明。普通表格里按行号加行、删行、排序的，后来又动过行的不再核对（`recheckUnknown`）。
- 一次限流超过 10 秒，或额度用完，停下，`stop.issue.retryAt` 写明什么时候能再试。

## 退回

- `values` 从最后一步往前退，只交出状态是 `applied`、`undoable` 为 true 的处；驱动报 `unchanged` 的已经是原来的样子，算 `undone`。退回也走上一节，同一处的账本里另记一次写入，`AssistantChange.undoing` 表示这时的状态说的是退回。
- 用户打字说要撤销时，模型用 `suggest_undo` 指出退哪一篇、哪几处，`undoSuggestion.ts` 从账本里对出 `changeIds`，存进那条消息的 `undo`，界面给按钮；用户点了才调用 `undo`。计划阶段的工具，什么都不写。
- 给了 `changeIds` 就只退这几处，退到一半停住的不行。没做完的计划和卡片留着，退完回到原来的状态，剩下的还能接着做。之后又写过同一处的一起退（`undoChoice.ts`）；没有选的和正在写的记上这一次的 `undo_round`，当作已经试过，停下再接着做也不会退到它们。`AssistantChange.undoable` 表示这一处现在能不能单独退。
- 在线表格按整行认行，所以退回一格时要按时间跟上后来别的任务对同一行的写入（`laterWrites.ts`），不然 AI 自己后来写的旁边一格会让这一格退不了。整段、整行的不跟：退回时会把后来写的一起盖掉，记成 `changed-by-others`。
- `mark` 按列记（`connectors/gridRows.ts` 的 `mark`、`written`），`marks` 只合并自己写的那几列；步骤里的 `mark` 是核对时读到的整行，靠它认行；有别人同时改了这一行时另有 `noted`，只有自己写的几格是新的，靠它分出哪些是别人改的。不能拿读到的整行当作“自己写的”。
- 加的行、删的行认自己那一份用 `pickAdded`、`slotsBetween`：写之前数好一样的有几行，记进请求。
- `stop` 写了 `forGood` 是结束停住的任务：不联网、不核对，正在写的记成 `unknown` 请用户自己看，还没做的记成 `not-reached`；退到一半的就留在那里，还能再点一次“退回去”。
- 在 `stopped` 时整个退回：先核对没有结果的，还没做的记成 `not-reached`，以后不再做。
- 没退成的仍是 `applied`，`reason` 写明原因，可以再点一次“退回去”。平台本来就退不了的（例如发出去的回复）写 `not-undoable`。
- 原值清除或过期后不能逐处退回，原因 `original-cleared`；整篇退回不受影响。
- `version` 先用 `changesSince` 查有没有别人改过，查不到写“可能有”；这次查询在 `undo` 调用里等结果，其余的都由任务自己去做。用户勾了之后、真正退之前再查一次，和卡片上写的不一样就重新出卡片（`again`）。退成之后，这一篇的处都算 `undone`。

## 模型

- 用资料库的唯一出口 `LibraryModelGateway`，用途 `assist`，和问答用同一个模型；没有指定时 `send` 抛 `model-not-selected`，不存、不发。收回授权时正在发的马上停下，任务停在两步之间；欠费、额度用完是 `model-no-balance`，同样停在两步之间，充值后能接着做。
- 请求来源 `document_assistant` 登记在 `private-model-request`，因此不写诊断记录、不启动 MCP。不要绕过这个出口另建一个。包里的命令行程序认不认得它，由 `scripts/assert-private-query-sources.mjs` 在打包时检查。
- 一次任务最多 60 轮或 30 分钟，不算等用户的时间。
- 表再长，一次请求也放得下：结果按窗口大小截断并写明从哪里接着读；分批写内容时每一批是一次独立的请求，不带前面几批的对话。
- 收尾的话只在每一处都写成以后才问模型；有文档没有读全时，提示里写明不能说全部完成。

## “怎么点”

`guides/` 随产品发布，不在运行时抓网页。超过 `ASSISTANT_LIMITS.guideDays` 没有核对的只给官方链接。发版前运行 `pnpm guides:check`（要联网）：官方说明页变了、按钮名找不到了、太久没核对，都会报出来；看过页面、改好步骤和 `checkedOn` 之后加 `--update`。

## 清理

- 对话和账本里的原值、新值、计划里的例子和待发的请求，30 天后清掉；对话和“改了几处、什么时候”留着。`clearOriginals`、`removeThread` 立即清，数据库文件里也擦除（`secure_delete`）。清掉的还有位置里的行名、小标题和划中的原文，和认行用的摘要；只留第几行、哪一列。
- 原值清掉以后，没做完的任务只能重新出计划，没有结果的记成 `unknown`。等了 30 天还没有决定的卡片作废，任务变成 `stopped`，原因 `time-limit`。
- 账号移除后它的数据要一起删：启动后和每 10 分钟对照一次 `DocumentEditing.accounts()`，已经不在里面的账号，任务、账本和原值都删掉。读不到名单时什么都不删。
- 改过的文档做完后，资料库里整理过的（`ready`、`partial`）请它重新整理，一天最多一次；只登记了标题的只核对一次最新版本，不发给模型。没有登记过的不自动加进资料库。

## 装配和关闭

`index.ts` 导出 `createDocumentAssistant(deps)`，返回 `service`（`IDocumentAssistantService`）、`documents`（`IAssistantDocumentsService`）和 `disposeAllAndWait()`。依赖只有 `ConnectorsRuntime.editing`、`LibraryRuntime` 的 `catalog`、`gateway`、`remoteIndex`，以及 `broadcast`、`dataDir`、`logger`、`timings`，写法同 `createInbox`。

资料库、连接器之后创建，构造时不读写磁盘。关闭时先停这里，再停连接器和资料库：不再发出新的，等手上这一次平台请求有结果，时长由装配方限制（`node.ts` 给 300 毫秒，和连接器合用 600 毫秒，因为全部收尾只有 1 秒）；没等到的留在 `sending`，下次启动后核对。

桌面版和 Linux 网页版装配；远端 Core 和 stdio 入口没有连接器，也就没有这两个服务。
