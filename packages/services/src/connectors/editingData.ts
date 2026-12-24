import type {
  AssistantUnreadReason,
  ConnectorIssue,
  EditAccess,
  EditAction,
  EditableKind,
  EditColumnType,
  EditLoss,
  EditSkipReason,
  EditSpot,
  EditTest,
} from "@mcode/shared";

/**
 * 读文档、改文档时来回传的数据，规则见 editing.ts。全部能转成 JSON：步骤和每一处都要先存进库再发出。
 * 各种 id 和 mark 由驱动编码，调用方只保存、比较和原样交回，不解析。
 */

export interface ConnectorDocumentRef {
  remoteId: string;
  remoteType: string;
}

/** 只看网址认出来的，不联网。 */
export interface RecognizedDocument {
  /** 从网址里取，写法和 RemoteItem.remoteId 相同；网址里没有文档编号时为 null。 */
  remoteId: string | null;
  /** 对外发布的链接：官方接口认不出对应哪一篇，登录了也读不了。 */
  published?: true;
}

export interface EditableDocument extends ConnectorDocumentRef {
  kind: EditableKind;
  title: string;
  url: string;
  /** 平台不肯说时为 unknown：要到存版本或第一次写时才知道，不能当成有。 */
  canEdit: EditAccess;
  canComment: EditAccess;
  /** 所有者禁止复制或下载：不读，也不改。 */
  restricted?: true;
  abilities: EditAbilities;
}

/** 这一类文档用接口能做什么。上层只看这里，不按产品区分。 */
export interface EditAbilities {
  /**
   * 没有列出的动作不能放进计划，改为告诉用户怎么点。已经授权修改、但平台少给了某一项权限的，去掉对应的
   * 动作；还没有授权的不去掉，否则出不了计划。
   */
  actions: readonly EditAction[];
  /** 能不能存历史版本，存了能不能用接口整篇退回；keptDays 是平台写明的保留天数。 */
  version: { restorable: boolean; keptDays: number | null } | null;
  /**
   * row 表示只能逐条记录查。needsGrant 为 true 时读评论、回复、标成已解决都要评论授权；为 false 时读评论
   * 有文档授权就行，回复用修改授权。
   */
  comments: { by: "document" | "row"; needsGrant: boolean } | null;
  /** 新的行能插在某一行上面，例如表尾的合计行；没有写的只能接在最后。 */
  addRowsAbove?: true;
}

export interface EditOutline {
  /** 文字文档的标题层级；表格为空。 */
  headings: ReadonlyArray<{ blockId: string; level: number; text: string }>;
  grids: readonly EditGrid[];
}

/** 一张工作表或数据表。 */
export interface EditGrid {
  id: string;
  name: string;
  columns: readonly EditColumn[];
  /** 平台没有给时为 null。 */
  rowCount: number | null;
  /**
   * 表头上面写了字的行，例如标题、单位、统计时间，各格的文字已经用“ | ”连好；整张表只写了一行字时，就是那一行。
   * 数据行里没有它们，要另外交给用的人。
   */
  leading?: ReadonlyArray<{ row: number; text: string }>;
  /** 这个页签里不是普通的表格，接口读不出来，columns 为空。 */
  unsupported?: true;
}

export interface EditColumn {
  id: string;
  /** 在线表格是表头那一格的文字；没有表头时为空字符串，这时用 id 称呼这一列。 */
  name: string;
  type: EditColumnType;
  /** 公式、引用、自动编号等不能填的为 false。 */
  writable: boolean;
  /** 单选、多选和下拉列已有的选项。 */
  options?: readonly string[];
}

export interface EditPage<T> {
  items: T[];
  /** null 表示读到底了。中途失败必须抛错，不能提前正常结束。 */
  nextCursor: string | null;
  /** 这一页里读不出文字的部分有几处（图片、附件、嵌入的内容）。 */
  unread: number;
  /** 不止是图片：可能有整行、整列没有给出来。有了它就不能说读全了，也不能拿来断定一共几行。 */
  gap?: EditGap;
}

/** 看不到的记录、放不下的列，和没能查清有没有的图片。 */
export type EditGap = Extract<
  AssistantUnreadReason,
  "hidden-records" | "too-wide" | "pictures-unchecked"
>;

/** mark 是读到时内容的摘要，用来判断之后有没有被改过。 */
export interface TextBlock {
  blockId: string;
  /** cell 是文字文档里表格的一格。 */
  kind: "heading" | "paragraph" | "list" | "quote" | "cell" | "other";
  spot: EditSpot;
  text: string;
  /** 平台不让单独改的块（分栏、嵌入的表格等）为 false。 */
  editable: boolean;
  mark: string;
}

export interface GridRow {
  /** 在线表格的会随插行、删行变化，只能当线索，真正认行靠 mark。 */
  rowId: string;
  /** 平台上的真实行号，给人看；没有行号的表为 null。 */
  row: number | null;
  /** 给人看的行名，和步骤里 EditSpot 的 name 是同一套规则，见 gridRows.ts 的 nameColumns。 */
  name: string;
  /**
   * 键是 EditColumn.id。raw 是表里存的数，只在它和 shown 显示的不是同一个数时给：格子设成不显示小数，照显示的
   * 加起来会差几十元。
   */
  cells: Readonly<Record<string, { shown: string; formula?: true; raw?: number }>>;
  /** 整行的摘要，含每一格：要改的格子单独比较，行被挪动时靠其余格子重新找到它。 */
  mark: string;
  /** 现在被隐藏或被筛掉了，用户在网页上看不到这一行。 */
  hidden?: true;
}

export interface DocumentComment {
  id: string;
  /** 平台明确给出的位置。只给了划中的原文时为 null，由调用方拿 quote 到全文里找，驱动不猜。 */
  place: EditPlace | null;
  /** 被划中的原文；全文评论为空字符串。 */
  quote: string;
  /** 平台不给作者时，author 和 mine 都为 null。 */
  author: string | null;
  mine: boolean | null;
  text: string;
  createdAt: number;
  resolved: boolean;
  replies: ReadonlyArray<{
    author: string | null;
    mine: boolean | null;
    text: string;
    createdAt: number;
  }>;
  /** 回复没有读全时为 false：可能有人已经说了“不用改”，这一条只列出来，不处理。 */
  repliesComplete: boolean;
  /** 平台不允许用接口回复或标记的为 false。 */
  canReply: boolean;
  canResolve: boolean;
  /** 覆盖原话、全部回复和是否已解决。 */
  mark: string;
}

export type EditPlace =
  | { kind: "block"; blockId: string }
  | { kind: "row"; gridId: string; rowId: string }
  | { kind: "cell"; gridId: string; rowId: string; columnId: string }
  | { kind: "comment"; commentId: string };

/** 换成平台格式由驱动负责；以“=”开头而 kind 不是 formula 的，按文字写。 */
export type EditValue =
  | { kind: "empty" }
  | { kind: "text"; text: string }
  | { kind: "number"; value: number }
  /** YYYY-MM-DD 或 YYYY-MM-DD HH:mm，按北京时间。 */
  | { kind: "date"; date: string }
  | { kind: "flag"; value: boolean }
  /** 整个替换，要追加时把原来的也列上。不在已有选项里的，要先列进 newOptions。 */
  | { kind: "options"; names: string[] }
  /** 只能填本人，或照抄这一列里另一行的人：有的平台只给编号，按姓名填会填错人。 */
  | { kind: "people"; from: "me" | { rowId: string; seen: string } }
  | { kind: "link"; text: string; url: string }
  | { kind: "formula"; formula: string };

/** columns 是读到时的全部列：在线表格的列编号会随插列变，要按表头文字重新找到当时的那一列。 */
interface GridTarget {
  gridId: string;
  columns: ReadonlyArray<Pick<EditColumn, "id" | "name">>;
}

/** newOptions 是用户同意新增的选项。 */
interface GridValuesTarget extends GridTarget {
  newOptions: ReadonlyArray<{ columnId: string; name: string }>;
}

/** 交给驱动的一个改动。seen 是读到时，或上一步核对后得到的最新 mark；格子用整行的。 */
export type EditChange =
  /** find 为 null 时换掉整段的文字；否则只换这一小段，它必须在段落里恰好出现一次。保留原来的样式。 */
  | {
      action: "set-text";
      items: ReadonlyArray<{ blockId: string; seen: string; find: string | null; text: string }>;
    }
  /** after 为 null 时插在最前面。 */
  | {
      action: "insert-text";
      after: { blockId: string; seen: string } | null;
      items: ReadonlyArray<{
        kind: "heading" | "paragraph" | "list";
        /** 只用于 heading，1 到 6。 */
        level?: number;
        text: string;
      }>;
    }
  | (GridValuesTarget & {
      action: "set-values";
      items: ReadonlyArray<{
        rowId: string;
        seen: string;
        values: Readonly<Record<string, EditValue>>;
      }>;
    })
  /** above 不为 null 时插在这一行上面，只用于 addRowsAbove 的文档；为 null 时接在最后。 */
  | (GridValuesTarget & {
      action: "add-rows";
      above: { rowId: string; seen: string } | null;
      items: ReadonlyArray<{ values: Readonly<Record<string, EditValue>> }>;
    })
  /** 清空格子用 set-values。 */
  | {
      action: "remove";
      items: ReadonlyArray<{
        place: Extract<EditPlace, { kind: "block" | "row" }>;
        seen: string;
      }>;
    }
  /**
   * 真的调换行的顺序，所有人都会看到。afterEdits 只在出计划时给：同一张表在排序之前还有别的改动要做，所以现在
   * 已经排好、或只有一行，都不能当成不用排。
   */
  | (GridTarget & {
      action: "sort";
      by: ReadonlyArray<{ columnId: string; descending: boolean }>;
      afterEdits?: true;
    })
  /** 新建一个筛选视图；不改全局筛选，也不改别人的视图。 */
  | (GridTarget & { action: "add-view"; name: string; conditions: readonly EditCondition[] })
  /** 纯文字，不带 @；对方照样会收到平台的评论通知。 */
  | { action: "reply"; commentId: string; seen: string; text: string }
  | { action: "resolve"; commentId: string; seen: string; resolved: boolean };

export interface EditCondition {
  columnId: string;
  test: EditTest;
  /** empty、not-empty 时为空数组；is 有几个值时，等于其中一个就算。 */
  values: readonly string[];
}

/** 改动里的每一处要么在 steps 里，要么在 skipped 里；除了 followsPrevious 的一串，只出现一次。 */
export interface PreparedChange {
  steps: EditStep[];
  skipped: readonly SkippedPlace[];
  /** 其他人打开时看到的也会变，例如排序、大家都看得到的新视图。 */
  affectsEveryone: boolean;
  /** 有要删除的、退回时能加回来的：哪些内容加不回来，出计划时要说。 */
  undoLoses?: readonly EditLoss[];
  /** 新的行插在合计上面，合计却不会把它们算进去：合计是写死的数，或公式里看不出是对上面这些行求和。 */
  totalSkipsRows?: true;
}

/**
 * item 是它在 change.items 里的下标，prepareUndo 时是在 step.places 里的下标，没有列表的动作为 0。
 * 只能用它对回原来的改动：行号会变，顺序也可能被驱动调整。columnId 只有填格子、加行时有。
 */
interface PlaceOrigin {
  item: number;
  columnId: string | null;
  spot: EditSpot;
}

export interface SkippedPlace extends PlaceOrigin {
  reason: EditSkipReason;
  /** reason 为 invalid-value 时，这一列要的是什么。 */
  expects?: EditColumnType;
}

/** 恰好一次平台写请求。 */
export interface EditStep {
  /** 驱动自己编码的请求，含原值的摘要和平台支持的去重值。 */
  request: string;
  /** 发出时要有哪一项授权。 */
  grant: "edit" | "comments";
  /**
   * 一处要几次请求才做得完：第一步新建，后面的往里填，例如先建视图、再设条件。这一串的 places 是同一处
   * （item、columnId 相同），全部写成才算写成；前一步没有写成，后面的不做。
   * 退回，或做到一半没做完要撤掉时，只把第一步交给 prepareUndo，所以它的 request 里要有整件事的样子。
   */
  followsPrevious?: true;
  /**
   * 说不清有没有写进去、核对后又是原样时，能不能把同一个 request 再发一次。
   * same-result：写的是确定的值，迟到的那次写进来结果也一样；idempotency-key：平台按去重值只做一次；
   * never：再发可能变成两份，或平台写明不许重放。
   */
  resend: "same-result" | "idempotency-key" | "never";
  /** 至少一处；排序、新建视图、整篇退回也有一处，place 为 null。 */
  places: readonly EditStepPlace[];
}

export interface EditStepPlace extends PlaceOrigin {
  /** 新增的内容写入之前还没有位置。 */
  place: EditPlace | null;
  /** 显示的文字；格子原来是空的、或清空了，用空字符串。null 只表示没有这一边：新增的没有改前，删掉的没有改后。 */
  before: string | null;
  after: string | null;
  /** 退回用的平台原值，只有驱动看得懂；退不回，或只要清空就行时为 null。 */
  restore: string | null;
  /** 写成之后能不能用接口单独退回这一处。不能的有排序、删掉以后不能重建的记录。 */
  undoable: boolean;
}

export type EditRequest = Pick<EditStep, "request" | "grant"> & {
  /** 步骤写了 followsPrevious 时是上一步核对后的 receipt，否则为 null。 */
  previous: string | null;
};

/**
 * 发出过的一步。receipt、place 和 mark 换成核对后得到的。mark 没有核对到时为 null（例如用户自己说“写成了”），
 * 这时用 request 里的原值找到这一处，再看是不是 after 的样子。
 */
export type SentStep = EditRequest & {
  places: ReadonlyArray<EditStepPlace & { mark: string | null }>;
  receipt: string | null;
};

export type EditApplyResult =
  | { state: "applied"; receipt: string | null }
  /**
   * 发出去了，平台明确说没有做。仍要核对一次，不凭错误码断定。限流的一定带 retryAt，平台没有说多久时按
   * 10 秒后。
   */
  | { state: "refused"; issue: ConnectorIssue }
  /** 超时、断线、中途取消，或平台没有给出明确结果。 */
  | { state: "unknown"; receipt: string | null }
  /** permitted 返回了 false，没有发出。 */
  | { state: "not-permitted" };

export type EditPlaceNow =
  /**
   * 已经是要写的样子。shown 是现在显示的；place 只在新增或位置变了时有；mark 是写完之后的（格子用整行的）。
   * 删掉的正好是这一处时也是它：shown 为空字符串，place 和 mark 为 null。视图、排序没有 mark。
   */
  | { state: "as-written"; shown: string; place: EditPlace | null; mark: string | null }
  | { state: "as-before" }
  /** 既不是写入的，也不是原来的。 */
  | { state: "different"; shown: string }
  /** 要改的那一处找不到了，被别人删了或挪走了。 */
  | { state: "gone" }
  /** 分不清：新增的内容出现了两份相同的，或行挪动过、可能写到了别的行。 */
  | { state: "unclear" };

export interface SavedVersion {
  versionId: string;
  /** 能不能用接口整篇退回；只能留一份只读副本的为 false。 */
  restorable: boolean;
}
