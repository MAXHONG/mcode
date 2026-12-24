import type { ConnectorGrantState, ConnectorText, EditableKind } from "@mcode/shared";
import type {
  ConnectorDocumentRef,
  DocumentComment,
  EditableDocument,
  EditApplyResult,
  EditChange,
  EditOutline,
  EditPage,
  EditPlaceNow,
  EditRequest,
  GridRow,
  PreparedChange,
  RecognizedDocument,
  SavedVersion,
  SentStep,
  TextBlock,
} from "./editingData.js";

/**
 * 连接器改文档的能力，由驱动实现；公司文档助手只通过下面的 DocumentEditing 使用它，不认识具体产品。
 * 规则见 docs/document-assistant/2026-12-23-document-assistant-spec.md 第 4 到 7 节。
 *
 * 约定：
 * - 只有 apply 和 saveVersion 会改平台上的东西，平台工具另有一张写死的写入名单给它们用，其余方法只读。
 *   没有修改授权也能出计划，所以 prepare 等只读方法只要文档授权；
 * - 要不要评论授权因文档而异（abilities.comments.needsGrant），由驱动核对：读评论，和 prepare、check 里
 *   要重新读那条评论的，没有时抛 permission-missing，不联网；
 * - 某项授权没有或失效时抛 permission-missing，失效的先用 reportGrants 报告；不能抛 signed-out（会让整个账号
 *   退出）。detail 写缺的那一项（ConnectorGrant.id）：读哪一类文档要哪一项只有驱动知道，请用户补授权全靠它；
 * - 只读方法可以按现有规则重试。apply 最多发出一次平台写请求，不自动重发。只有平台明确说这一次没有做时例外，
 *   每次都要重新比对、重新调用 permitted 之后再发：令牌过期换一次；一时忙、三秒之内就好的最多再发 3 次；
 * - 每次平台请求最多等 30 秒，由驱动计时；写请求到了时间就是 unknown；
 * - 在线表格的行号会变：比对、核对、退回都先用 mark 里其余格子确认是同一行，再看要改的那一格。
 *   只看那一格不够，空格子到处都一样。找不到或不止一行时算找不到，不写。
 */
export interface ConnectorEditing extends ConnectorDocumentReading {
  /**
   * 把一个改动拆成若干步，每一步恰好一次平台写请求，按顺序做。这里重新读一遍目标：和 seen 不一样的、
   * 找不到的、写不了的，以及原来就是这样的，都放进 skipped。
   * - 同一行的几格、平台只能整块替换的同一块里的几处，放进同一步：分开写时，前一步会被后一步当成别人
   *   改的；
   * - 整块替换的要比对整块，不然会盖掉别人刚在旁边改的；
   * - 按行号、序号删除的，一步只删连续的一段，从后往前删。
   */
  prepare(
    ref: ConnectorDocumentRef,
    change: EditChange,
    signal: AbortSignal,
  ): Promise<PreparedChange>;
  /**
   * 写入的唯一出口，顺序固定：再读一次目标 → 调用 permitted → 发出。permitted 之后、发出之前不能再等
   * 别的事（例如排队），否则用户点了停止还会写出去。
   * 抛 ConnectorError 表示确定没有发出，其中 conflict 是有一处已经不是原样，整步都没发。发出去以后被平台
   * 拒绝的（包括限流、没有权限）返回 refused，不抛错。平台没有把这个写请求开放给应用、补授权也没有用时，也
   * 抛 conflict：重新出的计划里这几处以 by-hand 跳过。
   * signal 中止时，还没发出的抛 interrupted，已经发出的返回 unknown。
   */
  apply(
    ref: ConnectorDocumentRef,
    step: EditRequest,
    permitted: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<EditApplyResult>;
  /**
   * 重新读这一步的每一处，返回的 places 和 step.places 同序同长；receipt 是核对时找回来的，没有找到就用
   * step 里的。可以反复调用，重启之后也能用：只靠 step 里的内容，不靠内存。
   * 写入时的行号和现在按内容找到的不一样，说明中间有人插了行、可能写到了别的行：unclear。
   * 删除之后，少掉的不正好是这几处，或平台说删了、隔几次读都还在：unclear。
   */
  check(
    ref: ConnectorDocumentRef,
    step: SentStep,
    signal: AbortSignal,
  ): Promise<{ places: EditPlaceNow[]; receipt: string | null }>;
  /**
   * 退回 step.places 里给出的几处（可以只是当时的一部分）要做的步骤。现在已经不是写入的样子的放进
   * skipped，不覆盖别人的修改；已经是原来的样子的原因为 unchanged。只能整块替换的，在现在的内容上
   * 只换回这几处。
   */
  prepareUndo(
    ref: ConnectorDocumentRef,
    step: SentStep,
    signal: AbortSignal,
  ): Promise<PreparedChange>;

  /**
   * 存一个历史版本，要修改授权。这一篇存不了时返回 null。没有编辑权限时抛 document-forbidden：有的平台
   * 只有这样才能在动手之前发现。重复调用只会多一个版本；平台没有版本名时忽略 name。
   */
  saveVersion(
    ref: ConnectorDocumentRef,
    name: string,
    signal: AbortSignal,
  ): Promise<SavedVersion | null>;
  /** 存这个版本之后有没有别人改过；平台说不清时 others 为 null。本人在网页上改的不算别人。 */
  changesSince(
    ref: ConnectorDocumentRef,
    versionId: string,
    signal: AbortSignal,
  ): Promise<{ others: boolean | null }>;
  /**
   * 整篇退回到这个版本的一步，交给 apply 发出；只有 SavedVersion.restorable 为 true 时可用。
   * 核对时能看出已经是这个版本的内容才算 as-written，看不出来的 unclear。
   */
  prepareRestore(
    ref: ConnectorDocumentRef,
    versionId: string,
    signal: AbortSignal,
  ): Promise<PreparedChange>;
}

export interface ConnectorDocumentReading {
  /** 网址换成能打开的文档，需要时联网；快捷方式换成它指向的那一篇。不是文档时抛 link-unsupported。 */
  locate(url: string, signal: AbortSignal): Promise<EditableDocument>;
  inspect(ref: ConnectorDocumentRef, signal: AbortSignal): Promise<EditableDocument>;
  outline(ref: ConnectorDocumentRef, signal: AbortSignal): Promise<EditOutline>;
  /**
   * 文字文档，按顺序一页一页给；里面的表格每一格是一个 TextBlock。翻页途中发现文档变了时抛 conflict，
   * 由调用方从头再读；rows 也一样。
   */
  blocks(
    ref: ConnectorDocumentRef,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<EditPage<TextBlock>>;
  /** 一张工作表或数据表的数据行，不含表头，包括被隐藏和筛掉的。 */
  rows(
    ref: ConnectorDocumentRef,
    input: { gridId: string; cursor: string | null },
    signal: AbortSignal,
  ): Promise<EditPage<GridRow>>;
  /** abilities.comments.by 为 row 时必须给 row，否则给 null。一页是空的也可能还有下一页。 */
  comments(
    ref: ConnectorDocumentRef,
    input: { row: { gridId: string; rowId: string } | null; cursor: string | null },
    signal: AbortSignal,
  ): Promise<EditPage<DocumentComment>>;
}

export interface EditingAccountRef {
  connector: string;
  accountId: string;
}

/**
 * 一类授权合起来的状态：必须的几项都有才是 granted；否则有一项在等审核就是 pending-review，有一项失效就是
 * expired，其余（包括从来没有勾选过）是 missing。
 * grants 是要补的几项，直接交给 beginLogin 去申请；已经齐了，或连接器没有这一类时为空。
 */
export interface EditingGrant {
  state: ConnectorGrantState["state"];
  grants: string[];
}

export interface EditingAccount extends EditingAccountRef {
  /** 产品的名称。 */
  title: ConnectorText;
  signedIn: boolean;
  /** 平台有没有说明登录的是谁。为 false 时要写明“没有核对过修改人是谁”。 */
  identified: boolean;
  /** 能不能读正文。可选的几项（例如在线表格）没有也算能读，缺了它们的文档读的时候才知道。 */
  documents: EditingGrant;
  edit: EditingGrant;
  comments: EditingGrant;
  /** 和读文档有关的每一项授权各是什么状态，没有要过的写 missing。 */
  reading: readonly ConnectorGrantState[];
}

/**
 * 连接器核心提供给公司文档助手，按账号找到驱动，统一核对授权、记次数和账号故障。失败抛 ConnectorError。
 * 驱动抛出其他错误时：apply 一律当作 unknown，其余方法转成 internal。账号不在了抛 not-found，已经退出抛
 * signed-out，连接器不能用在公司文档助手里抛 document-unsupported。
 */
export interface DocumentEditing {
  /** 只列能用在公司文档助手里的连接器，包括已经退出、还没有移除的账号。不联网。 */
  accounts(): Promise<EditingAccount[]>;
  /**
   * 网址是哪个产品的，不联网，没有登录也能认。remoteId 和资料库登记的写法相同；是这个产品、但网址里
   * 没有文档编号时为 null。不认识的网址返回 null。
   */
  recognize(url: string): (RecognizedDocument & { connector: string }) | null;
  /** 资料库里登记过的一篇是哪一种，不联网；处理不了的为 null。 */
  kindOf(connector: string, document: ConnectorDocumentRef): EditableKind | null;
  /**
   * 交给 task 的 signal 在账号退出时也会中止；重新登录、补授权换了会话时抛 interrupted，可以再来一次。
   * task 自己抛的错误原样抛出。
   */
  read<T>(
    account: EditingAccountRef,
    signal: AbortSignal,
    task: (reading: ConnectorDocumentReading, signal: AbortSignal) => Promise<T>,
  ): Promise<T>;
  prepare: WithAccount<ConnectorEditing["prepare"]>;
  /**
   * 同一篇文档（按连接器和 remoteId，不按账号）同一时刻只有一个写请求，apply 和 saveVersion 一起排队；
   * 排完队、再读一次目标之后才调用 permitted。
   */
  apply: WithAccount<ConnectorEditing["apply"]>;
  check: WithAccount<ConnectorEditing["check"]>;
  prepareUndo: WithAccount<ConnectorEditing["prepareUndo"]>;
  saveVersion: WithAccount<ConnectorEditing["saveVersion"]>;
  changesSince: WithAccount<ConnectorEditing["changesSince"]>;
  prepareRestore: WithAccount<ConnectorEditing["prepareRestore"]>;
}

type WithAccount<F extends (...args: never[]) => unknown> = (
  account: EditingAccountRef,
  ...args: Parameters<F>
) => ReturnType<F>;
