import type { EditSpot } from "./edits.js";

/**
 * 一篇文档读到了多少。由程序按真正交给 AI、并且 AI 已经回应过的内容记：只取回来、还没有交给它，或已经挤出它的
 * 上下文、又没有记成要点的，都不算。停止、断网和重启以后仍然是停下来那时的数。
 */
export interface AssistantCoverage {
  /** 表格数行，不含表头；文字文档和本机文件数字，不含空白。 */
  unit: "rows" | "chars";
  read: number;
  /** 还不知道一共多少时为 null。 */
  total: number | null;
  /** 每一部分都读到了，也没有读不出的地方。只有为 true 才能说“读完整份”。 */
  complete: boolean;
  /** 图片、附件这些接口给不出文字的地方有几处。 */
  unread: number;
  /** 每张表一项，没有读过的也在里面，顺序和文档里一样；文字文档只有一项。还不知道有哪些时为空。 */
  parts: AssistantReadPart[];
  /** 太长、要分几段读时有值：一共几段，读完几段。读完以后，和不用分段时为 null。 */
  pieces: { done: number; total: number } | null;
  /** 从平台取几张工作表时有值：取回了几张，一共几张。只是取回来，AI 还没有看；它回应以后为 null。 */
  fetched: { done: number; total: number } | null;
  /** 有内容因为没有授权没读时，缺的是哪一项授权（ConnectorGrant.id）；补上以后就能读。 */
  grant?: string;
}

export interface AssistantReadPart {
  /** 工作表、数据表的名字；文字文档为 null。 */
  grid: string | null;
  read: number;
  /** read 里面只由程序逐行筛选、计数或合计过，没有交给 AI 看的行数。 */
  counted: number;
  total: number | null;
  /** 这一部分的字或行都读到了；为 true 时 unread 仍可能不是 0。 */
  complete: boolean;
  unread: number;
  /** 从头连着读到哪里；一点没读、已经读完，或不是从头连着读的，为 null。行的 name 不填。 */
  until: EditSpot | null;
  /** 没有读完的原因，complete 为 true 时为 null。 */
  reason: AssistantUnreadReason | null;
}

export type AssistantUnreadReason =
  /** AI 没有去读，或还没有读到。 */
  | "not-read"
  /** 超过这个模型一次能读的量。 */
  | "too-long"
  /** 超过每张表的行数上限（ASSISTANT_LIMITS.gridRows）。 */
  | "row-limit"
  /** 读的时候一直有人在改，没有读完整。 */
  | "changing"
  /** 设置了禁止复制或下载，不读。 */
  | "restricted"
  | "no-access"
  /** 用户还没有授权 Mcode 读这一类文档，和他自己能不能看无关。缺哪一项见 AssistantCoverage.grant。 */
  | "not-authorized"
  /** 账号缺一项授权，但不知道是哪一项，或者要公司的管理员开通：没有按钮可以补。 */
  | "not-enabled"
  /** 所在的账号没有登录，或者带来它的插件卸载了。 */
  | "signed-out"
  /** 带来它的连接器没有运行：插件停用了、在等用户允许，或者反复出错被停下。 */
  | "connector-stopped"
  | "unsupported"
  /** 已经删除，或移走了。 */
  | "removed"
  /** 超过接口能读的大小。 */
  | "too-large"
  /** 开了高级权限，用户看不到的记录平台不会说有几条。 */
  | "hidden-records"
  /** 列太多，后面的列没有读。 */
  | "too-wide"
  /** 文字都读到了，没能查清里面有没有图片。 */
  | "pictures-unchecked"
  /** 平台暂时没有给出来，例如限流、断网。 */
  | "failed";

/** 一次回答用到的一篇文档读了多少，回答以后不再变。 */
export interface AssistantAnswerReading {
  /** 用户给的一篇没有打开时为 null，它还没有编号。 */
  document: number | null;
  /** 没有打开、资料库里也没有登记过的，不知道叫什么，为 null。 */
  title: string | null;
  coverage: AssistantCoverage;
}
