import type { ConnectorIssue, ConnectorText } from "../connectors/index.js";
import type { LibraryIssue, LibraryModelRef } from "../library/index.js";
import type { AssistantCard, AssistantCommentPlan, AssistantPlanItem } from "./cards.js";
import type {
  EditAction,
  EditableKind,
  EditColumnType,
  EditSkipReason,
  EditSpot,
} from "./edits.js";
import type { AssistantCoverage } from "./reading.js";

/**
 * document-assistant-shared 对外契约：一次任务的状态、结果和逐处清单；卡片在 cards.ts，读了多少在 reading.ts。
 * 规则见 docs/document-assistant/2026-12-23-document-assistant-spec.md。
 */

/** reading 读和想计划；waiting 等用户；running 正在改或正在退回；stopped 停住了，可以接着做；done 结束。 */
export type AssistantTaskState = "reading" | "waiting" | "running" | "stopped" | "done";

export type AssistantStop =
  /** interrupted：程序退出或电脑休眠；time-limit：到了时间或轮数上限；unsafe-removal：删掉的和预期的对不上。 */
  | { reason: "user" | "interrupted" | "time-limit" | "unsafe-removal" }
  /**
   * 没登录、断网、限流、次数用完、没有授权。document 是哪一篇的标题；没有打开过、也不知道标题时为 null。account
   * 是还没有打开就停住时用的账号，打开过的看任务里的 documents。
   */
  | {
      reason: "connector";
      issue: ConnectorIssue;
      document: string | null;
      account?: { connector: string; accountId: string };
    }
  /** 只用 model- 开头的几种和 too-long。 */
  | { reason: "model"; issue: LibraryIssue };

/** 任务里的一篇文档。还没有打开过的不在列表里。 */
export interface AssistantDocument {
  /** 任务里的编号，从 1 开始，不变；模型见到的是“文档 1”，见不到 id 和网址。 */
  number: number;
  /** 资料库里的本机文件没有连接器、账号和网址，只会是 source。 */
  connector: string | null;
  accountId: string | null;
  url: string | null;
  kind: EditableKind;
  title: string;
  /** 已登记进资料库时有值。 */
  libraryId: string | null;
  /** 只有 target 会被改；source 是查资料时读过的。 */
  role: "target" | "source";
  /** 正在读时，每读完一批就更新。 */
  coverage: AssistantCoverage;
  /** 动手之前存下的历史版本。 */
  version: { savedAt: number; restorable: boolean } | null;
}

export interface AssistantTask {
  id: string;
  threadId: string;
  state: AssistantTaskState;
  /** 正在退回，或退到一半停住了：这时“接着做”接着退，不回到原来的计划。 */
  undoing: boolean;
  /** 用户点了停止，正在等手上这一次平台请求的结果。 */
  stopping: boolean;
  /** 在另一个 Mcode 进程里做；停止、决定和退回照样能用。 */
  handledElsewhere: boolean;
  documents: AssistantDocument[];
  model: LibraryModelRef;
  /** 只在 waiting 时有。 */
  card: AssistantCard | null;
  /** 用户同意过的计划和每一项做到哪里，开始以后一直有；没有打勾的项也在里面。还没有同意过时为 null。 */
  plan: { note: string; items: AssistantItemProgress[] } | null;
  /** 最后一张计划点了“先不做”，也没有更早的还没做完。result 也为 null 时，文档没有改动过。 */
  declined: boolean;
  /**
   * 还没有计划时 planned 为 0；current 是正在读或正在改的地方。minutesLeft 按这一次已经用掉的时间估，至少写了
   * 几处、还要一分钟以上才有。
   */
  progress: {
    done: number;
    skipped: number;
    planned: number;
    current: { document: number; spot: EditSpot | null } | null;
    minutesLeft: number | null;
  };
  /** 只在 stopped 时有。 */
  stop: AssistantStop | null;
  /** 发过或跳过写入之后才有；只读的任务为 null，回答在对话里。 */
  result: AssistantResult | null;
  startedAt: number;
  /** 做完、停住，或停住、等着的时候回答完一句话的时间；正在做、刚出了卡片时为 null。 */
  finishedAt: number | null;
}

/** 同意过的一项现在做到哪里，数字都由程序按核对结果数。total 是下面几种加起来。 */
export interface AssistantItemProgress extends Pick<
  AssistantPlanItem,
  "id" | "document" | "action" | "text" | "grid" | "columns" | "danger"
> {
  total: number;
  /** 还没有做到的，含正在写的。 */
  ready: number;
  /** 改过、没有退回的。 */
  applied: number;
  undone: number;
  unknown: number;
  /** 没有做的，按原因合起来，多的在前。declined 和 left-out 是用户的意思，不算没做成。 */
  missed: Array<{
    /** null 是用户看过以后说没有写成。 */
    reason: AssistantSkipReason | null;
    count: number;
  }>;
}

/**
 * 全部由程序按核对结果生成，每一项做了多少见 AssistantTask.plan。note 是 AI 的说明；有任何一处没做成或不确定时
 * 为 null，不让它说“都做完了”。
 */
export interface AssistantResult {
  counts: {
    applied: number;
    /** 没有写的，不含下面 declined 和 leftOut 两种。 */
    skipped: number;
    /** 单独打勾的项，用户没有勾。 */
    declined: number;
    /** 用户说了不要改的。 */
    leftOut: number;
    notApplied: number;
    unknown: number;
    undone: number;
    /** applied 里面想退、没有退成的。 */
    notUndone: number;
  };
  note: string | null;
  /** 需要用户自己去平台做的，带步骤和官方说明；cannotSort 是没有排序的那一篇，和计划里的提示对应。 */
  todos: Array<{ text: string; guide: AssistantGuide | null } | { cannotSort: number }>;
  /** 计划里就写明不处理的评论，也要用户自己看：程序判断处理不了的，和 AI 说了原因的。原值清除以后为空。 */
  comments: AssistantUnhandledComment[];
  /** 做的过程中新来的评论，没有处理。 */
  newComments: number;
  /**
   * values 是还能逐处退回的处数；locked 是改过、但不能逐处退回的（例如排序），要退只能整篇退回；version 表示有能
   * 整篇退回的文档；expiresAt 是本机原值删除的时间。
   */
  undo: { values: number; locked: number; version: boolean; expiresAt: number | null };
}

export type AssistantUnhandledComment = Pick<
  AssistantCommentPlan,
  "document" | "text" | "author" | "quote" | "skipped" | "why"
>;

export type AssistantStepState =
  | "ready"
  | "sending"
  | "applied"
  | "not-applied"
  | "unknown"
  | "skipped"
  | "undone";

/** 逐处清单里的一行。已经清除原值的，before 和 after 为 null，其余照旧。 */
export interface AssistantChange {
  id: string;
  taskId: string;
  document: number;
  action: EditAction;
  spot: EditSpot;
  state: AssistantStepState;
  /** 正在退回这一处：state 是 sending 或 unknown 时，说的是退回的那一次。 */
  undoing: boolean;
  /** 现在能单独退回。 */
  undoable: boolean;
  before: string | null;
  after: string | null;
  /** 没写的原因；state 为 applied 时是没能退回的原因，例如之后被别人改过，或原值已经清除。 */
  reason: AssistantSkipReason | null;
  /** reason 为 invalid-value 时，这一列要的是什么。 */
  expects: EditColumnType | null;
  issue: ConnectorIssue | null;
  /** 平台现在显示的和写入的不完全一样时有值，例如日期换了格式。 */
  shown: string | null;
  /** 写完或跳过的时间；还没做到时为 null。 */
  at: number | null;
}

export type AssistantSkipReason =
  | EditSkipReason
  /** 用户没有勾选。 */
  | "declined"
  /** 用户说了这一处不要改。 */
  | "left-out"
  /** 一条评论的前一步没有做（正文没有改成、回复没有打勾），后面的回复、标成已解决也没有做。 */
  | "depends-on-failed"
  /** 同一行里要先写的内容没有写成，所以这一格也没有改，例如回复没写，状态就不改成“已回复”。 */
  | "row-incomplete"
  /** 停下来时还没有做到。 */
  | "not-reached"
  /** 同意以后才写内容的，AI 没有写这一处，例如资料里看不出该写什么。 */
  | "no-content"
  /** 本机的原值已经清除或过期，不能逐处退回。 */
  | "original-cleared";

/** 接口做不到时教用户怎么点。随产品发布，AI 只能选编号，网址由程序填。 */
export interface AssistantGuide {
  id: string;
  connector: string;
  kinds: EditableKind[];
  title: ConnectorText;
  /** 不超过 4 步。 */
  steps: ConnectorText[];
  url: string;
  /** YYYY-MM。超过 180 天没核对的只给链接，不显示步骤。 */
  checkedOn: string;
}
