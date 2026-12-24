import type { LibraryModelRef } from "../library/index.js";
import type { EditAction, EditLoss, EditSpot } from "./edits.js";

/** 等用户处理的卡片，和卡片里由程序写的提示。 */

/**
 * 等用户处理的卡片。除 note 和每项的 text 之外都由程序生成。digest 覆盖用户看到的内容，决定时原样带回；
 * needs-grant 和 in-use 两种提示不算在内，否则授权完、等别的任务结束后计划就作废了。
 */
export type AssistantCard = { id: string; digest: string } & (
  | {
      kind: "plan";
      /** AI 写的几句话，按纯文本显示。 */
      note: string;
      items: AssistantPlanItem[];
      /** 处理评论时逐条全部列出，包括不处理的；没有评论时为空。只是明细，同意按 items 算。 */
      comments: AssistantCommentPlan[];
      /** 实际读过、内容可能写进去的资料的标题。 */
      sources: string[];
      notices: AssistantNotice[];
    }
  /** 计划之外的、要单独打勾的；攒到最后一起问。 */
  | { kind: "extra"; items: AssistantPlanItem[]; notices: AssistantNotice[] }
  /** 有几篇没存成历史版本：勾了的只靠原值退回、继续做，没勾的不改。id 就是勾选用的编号。 */
  | { kind: "no-version"; documents: Array<{ id: string; document: number }> }
  /**
   * 整篇退回。others 为 true 表示之后有别人改过，会一起退掉；null 表示查不到，按可能有说明。again 表示用户勾过
   * 一次，退之前再查时和上次写的不一样了，要重新看过再勾。
   */
  | {
      kind: "restore";
      again: boolean;
      documents: Array<{ id: string; document: number; savedAt: number; others: boolean | null }>;
    }
  /**
   * 资料不够时问一个问题。不用 decide，用户直接打字回答。addable 是用户用名字提到、现在只能读的文档：点“把《X》
   * 也加进来”等于用 send 说这句话，documents 带上它的 libraryId，任务接着做。没有时为空。
   */
  | { kind: "question"; text: string; addable: Array<{ libraryId: string; title: string }> }
  /**
   * 要读评论，或点名的几篇一篇都读不了，因为没有授权。documents 是读不了的那几篇，没有这一项时是要读评论。
   * reviewing 表示在等管理员审核，再授权一次没有用。
   */
  | {
      kind: "grant";
      connector: string;
      accountId: string;
      grants: string[];
      reviewing: boolean;
      documents?: number[];
    }
);

export interface AssistantPlanItem {
  id: string;
  document: number;
  action: EditAction;
  /** AI 写的一句话，例如“把‘状态’改成‘已回复’”，按纯文本显示。 */
  text: string;
  /** 在哪一张工作表或数据表；文字文档为 null。 */
  grid: string | null;
  /** 会写的全部列，由程序给出，必须全部显示：text 可能漏说。填格子、加行才有，其余为空。 */
  columns: string[];
  /** 开始以后才逐处写内容的，AI 打算怎么写，按纯文本显示；内容已经定好的为 null。 */
  how: string | null;
  /** 新的行加在哪里：表尾、合计行上面，或只能接在合计行下面；不是加行时为 null。 */
  addedAt: "end" | "above-total" | "below-total" | null;
  /** 每一处都在卡片的 comments 里逐条列出来了，不用再举例。 */
  inComments: boolean;
  /** 多少处；exact 为 false 时是估计。 */
  count: number;
  exact: boolean;
  /** 其中原来有内容、会被换掉的；还没有逐处算时为 null，界面写“可能会换掉原来的内容”。 */
  overwrites: number | null;
  /** 其中用户在网页上看不到的行（隐藏或被筛掉）。 */
  hidden: number;
  /**
   * 改前由程序从文档里取。平时是几处例子：每一列、每一种公式至少一处；要单独打勾的和回复逐处全部列出，例如要删的
   * 是哪 12 行。少于 count 时，全部的用 listChanges({ itemId }) 读。how 不为 null 时，after 有值的是 AI 先写好的
   * 样例，开始以后照样写进去；其余为 null。
   */
  examples: Array<{ spot: EditSpot; before: string | null; after: string | null }>;
  /** 不为 null 时单独打勾，默认不勾。 */
  danger: AssistantDanger | null;
}

export type AssistantDanger =
  | "remove"
  | "irreversible"
  | "rewrite-most"
  /** 新的外部网址，或会联网、会拼出网址的公式。 */
  | "new-link"
  | "new-option";

/** 一条评论打算怎么处理。改正文、回复、标成已解决绑在一起：正文没改成，后两样都不做。 */
export interface AssistantCommentPlan {
  id: string;
  document: number;
  /** 评论的原话、作者和划中的原文，由程序取；平台不给作者时为 null。 */
  text: string;
  author: string | null;
  quote: string;
  /** 打算怎么改正文；不改时为 null。 */
  change: string | null;
  reply: string | null;
  resolve: boolean;
  /** 不为 null 时这一条不处理：找不准指的是哪一处；回复没读全；平台不让用接口回复。 */
  skipped: "place-unclear" | "replies-unread" | "cannot-reply" | null;
  /** AI 写的为什么不处理，例如“要你自己定预算”；会处理的，和 AI 没有说明的为 null。 */
  why: string | null;
}

export type AssistantNotice =
  /** 以谁的名义改。unverified 表示平台没有说明登录的是谁，要写明没有核对过。 */
  | { kind: "identity"; accountId: string; unverified?: true }
  | { kind: "model"; model: LibraryModelRef }
  /** 有几条回复会让别人收到通知。平台不说会通知几个人，不估。 */
  | { kind: "notifies"; comments: number }
  /** 其他人打开时看到的也会变，例如排序、大家都看得到的新视图。 */
  | { kind: "affects-everyone"; document: number }
  /** 有的地方不能逐处退回，要退只能整篇退回，连同之后别人改的一起退掉，例如排序。 */
  | { kind: "whole-undo"; document: number }
  /** 表的最后一行是合计：新加的行会接在合计下面，合计里也不会算上它们。 */
  | { kind: "below-total"; document: number }
  /** 新的行插在合计上面，但合计是写死的数，或看不出是对上面这些行求和，不会把它们算进去。 */
  | { kind: "total-skips-rows"; document: number }
  /** 删掉的能加回来，但这几样回不来。 */
  | { kind: "undo-loses"; document: number; what: EditLoss[] }
  /** 用户要排序，而这一类表格平台没有给排序的接口，计划里没有这一项。由程序写，模型可能忘了说。 */
  | { kind: "cannot-sort"; document: number }
  /** way 为 version 时还能整篇退回；keptDays 是平台写明的保留天数，没有写明为 null。 */
  | { kind: "undo"; document: number; way: "version" | "values"; keptDays: number | null }
  | { kind: "incomplete"; document: number }
  /** 原来同意过的计划还剩这么多处没有做，开始以后换成这一份。 */
  | { kind: "replaces-plan"; places: number }
  /** 要改的太多，这次先做前面这么多处。 */
  | { kind: "limited"; places: number }
  /** 大约要这么久才做完，不到一分钟的不写。可以先去做别的。 */
  | { kind: "takes-minutes"; minutes: number }
  /** 第一次修改、换账号或换模型提供方时出现。 */
  | { kind: "first-time" }
  /** 按钮变成“授权并开始”；reviewing 表示在等管理员审核。 */
  | {
      kind: "needs-grant";
      connector: string;
      accountId: string;
      grants: string[];
      reviewing: boolean;
    }
  /** 同一篇正在被另一个任务修改，等它结束或停下才能开始。 */
  | { kind: "in-use"; document: number; threadId: string };
