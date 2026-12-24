/**
 * 改文档用的公共词汇：动作、位置、跳过的原因。连接器驱动、任务服务和界面都用这一份，
 * 平台格式由驱动自己换算，这里不出现。
 */

/** text 文字文档；sheet 在线表格；table 一行一条记录的表（AI 表格、多维表格）。 */
export type EditableKind = "text" | "sheet" | "table";

/**
 * 全部动作。没有列在这里的（改权限、@ 别人、整篇覆盖、删整份文档、提交审批、发消息）做不出来。
 * sort 真的调换行，add-view 新建筛选视图，reply 回复评论，resolve 标成已解决或恢复。
 */
export type EditAction =
  | "set-text"
  | "insert-text"
  | "set-values"
  | "add-rows"
  | "remove"
  | "sort"
  | "add-view"
  | "reply"
  | "resolve";

export type EditColumnType =
  | "text"
  | "number"
  | "date"
  | "flag"
  | "option"
  | "options"
  | "people"
  | "link"
  | "other";

/** 平台不肯说时为 unknown：不能当成有，也不能当成没有。 */
export type EditAccess = "yes" | "no" | "unknown";

/**
 * 给人看的位置。文字都来自文档，界面按语言拼成“二、进度 第 3 段”“第 12 行 状态”；
 * 序号从 1 数。没有标题、没有行号（AI 表格的记录）、没有列名时为 null。
 */
export type EditSpot =
  /** 这个标题下面的第几段；标题自己是第 0 段。 */
  | { kind: "paragraph"; heading: string | null; index: number }
  /** 文字文档里第几张表格的一格。 */
  | {
      kind: "table-cell";
      heading: string | null;
      table: number;
      row: number;
      column: string | null;
    }
  /** name 用来认出是哪一行，由连接器给：整张表都取同一列，那一列各行的内容最不重复；没有这样的列时取几格连起来。 */
  | { kind: "row"; grid: string; row: number | null; name: string }
  | { kind: "cell"; grid: string; row: number | null; name: string; column: string | null }
  /** quote 是评论划中的原文；全文评论为空字符串。 */
  | { kind: "comment"; quote: string }
  | { kind: "grid"; grid: string }
  | { kind: "document" };

/** 几个条件之间是“并且”。日期和数字识别不了的格子不算符合，也不算不符合，单独计数。 */
export type EditTest =
  | "is"
  | "is-not"
  | "contains"
  | "not-contains"
  | "at-least"
  | "at-most"
  | "empty"
  | "not-empty";

/** 驱动给出的、这一处没有写的原因。 */
export type EditSkipReason =
  /** 原来就是要写的内容，不用写。 */
  | "unchanged"
  | "changed-by-others"
  | "gone"
  | "column-changed"
  | "read-only"
  | "locked"
  | "merged-cell"
  /** 原来是公式，要写的不是公式。 */
  | "formula"
  | "invalid-value"
  | "option-missing"
  | "person-unknown"
  /** 查不到这一格能填什么（下拉列表的设置读不出来），写了可能写进没有的选项，所以没有写。 */
  | "rules-unknown"
  /** 平台明确不接受。 */
  | "refused"
  /** 平台没有给应用这一项权限，重新授权也没有用，要用户自己在网页上做。 */
  | "by-hand"
  /** 做了就退不回来，例如排序；只在退回时出现。 */
  | "not-undoable";

/**
 * 删掉以后再加回来，哪些回不来：颜色、边框、行高等格式；评论；别处对它的引用（公式、关联的记录）；平台自己记的
 * 创建人、时间和自动编号。文字、公式、链接、下拉选项和数字格式都写回去，不在这里。
 */
export type EditLoss = "format" | "comments" | "references" | "history";
