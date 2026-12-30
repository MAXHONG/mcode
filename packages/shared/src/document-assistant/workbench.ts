import type { ConnectorIssue } from "../connectors/index.js";
import type { LibraryDocument } from "../library/index.js";
import type { AssistantGuide, AssistantTask, AssistantTaskState } from "./contract.js";
import type { EditAccess, EditableKind, EditTest } from "./edits.js";
import type { AssistantAnswerReading } from "./reading.js";

/** 工作台界面读写的类型：对话、筛选结果、文档列表、网页对应的文档，和几个操作的入参。 */

export interface AssistantThreadSummary {
  id: string;
  /** 取自用户的第一句话。 */
  title: string;
  /** 问的是哪一篇：最先打开的那一篇的标题；一篇都没有打开过时为 null。 */
  document: string | null;
  updatedAt: number;
  /** 最近一个任务的状态；还没有任务时为 null。 */
  state: AssistantTaskState | null;
}

export interface AssistantThread extends AssistantThreadSummary {
  /** 只有用户和 AI 说的话，按时间从早到晚；读到的正文不保存。 */
  messages: AssistantMessage[];
  /** 从早到晚。除了正在退回的，只有最后一个可能还没有结束。 */
  tasks: AssistantTask[];
}

export interface AssistantMessage {
  id: string;
  role: "user" | "assistant";
  /** AI 的话只显示文字：不渲染图片，不把文字里的网址变成链接。 */
  text: string;
  taskId: string;
  /** 这句话带着的筛选结果，用 getRows 读。 */
  rowsId: string | null;
  /** “告诉我怎么做”时附的步骤。 */
  guides: AssistantGuide[];
  /**
   * 用户要撤销以前的改动时，AI 建议退回：界面在这句话下面给“退回去”按钮，点了才退，直接交给 undo。changeIds 为
   * null 是那一次任务里还能退的全部；places 是当时能退的处数。
   */
  undo: { taskId: string; changeIds: string[] | null; places: number } | null;
  /**
   * AI 回答这句话时，这一次任务里读过的每一篇各读了多少；空数组表示没有读文档就回答了。用户的话、不是回答问题的话，
   * 和 4.7.1 以前的回答为 null。
   */
  reading: AssistantAnswerReading[] | null;
  createdAt: number;
}

/** 筛选给用户看的结果，由程序在读到的全部行上算出来，不经过模型转述。 */
export interface AssistantRows {
  id: string;
  /** 从哪一篇筛的，见任务里的 documents。 */
  taskId: string;
  document: number;
  grid: string;
  conditions: Array<{ column: string; test: EditTest; values: string[] }>;
  columns: string[];
  /** 最多 1,000 行。row 是平台上的真实行号，AI 表格没有。 */
  rows: Array<{ row: number | null; cells: string[]; hidden: boolean }>;
  matched: number;
  /** 日期、数字识别不了，所以没有算进去的行数，例如“待定”。不为 0 时要显示；blank 是没有填写的，也一样。 */
  unrecognized: number;
  blank: number;
  /** matched 里现在被隐藏或筛掉的行数。 */
  hidden: number;
  scanned: number;
  /** false 时 matched 只是读到的部分里的数量，不能当作总数。 */
  complete: boolean;
}

/** 每组最多 50 篇，一篇只出现在最靠前的一组。“这次用到的”在任务里，由界面排在最前面并去掉重复。 */
export interface AssistantDocumentGroups {
  /** 和正在写的话相关的；没有写字时为空。 */
  related: LibraryDocument[];
  starred: LibraryDocument[];
  recent: LibraryDocument[];
  recentEnabled: boolean;
  others: LibraryDocument[];
}

/** 网页停在的地址对应哪篇文档。 */
export type AssistantPage =
  | {
      state: "ready";
      document: {
        connector: string;
        accountId: string;
        kind: EditableKind;
        title: string;
        url: string;
        /** 已登记进资料库时有值。 */
        libraryId: string | null;
      };
      /** 资料库里登记过的不联网去问，为 unknown。 */
      canEdit: EditAccess;
      /** AI 最近一次改这一篇的时间，用来提醒刷新网页；没有改过时为 null。 */
      changedAt: number | null;
    }
  /** 几个账号都能打开：让用户选一次。 */
  | { state: "choose-account"; connector: string; accountIds: string[] }
  | {
      state: "unavailable";
      /**
       * not-connected 认得是哪个产品，但没有登录过；not-a-document 不是文档的网址；published 对外发布的链接，
       * 接口认不出对应哪篇文档；unsupported 这一类文档处理不了；no-access 这个账号没有权限看；
       * blocked-by-admin 公司的管理员没有放行；restricted 设置了禁止复制或下载；unrecognized 平台没有认出来；
       * failed 登录过期、没有授权读文档、断网、限流等，原因在 issue 里。
       */
      reason:
        | "not-connected"
        | "not-a-document"
        | "published"
        | "unsupported"
        | "no-access"
        | "blocked-by-admin"
        | "restricted"
        | "unrecognized"
        | "failed";
      /** 认得出是哪个产品时有值，用来给登录按钮。 */
      connector: string | null;
      issue: ConnectorIssue | null;
      /**
       * 不能改、但资料库里登记过的（例如插件带来的）：点名以后可以当参考。现在读不读得到原文，看这个账号和带来
       * 它的连接器，由界面判断。
       */
      reference?: { libraryId: string; title: string; connector: string; accountId: string };
      /** 登录着、只差读文档的授权时，要补的是哪个账号的哪几项。几个账号都没有授权时不猜，没有这一项。 */
      needs?: { accountId: string; grants: string[] };
    };

export interface AssistantSendInput {
  /** 点发送时生成；断线后用同一个值再发，不会变成两句话。 */
  requestId: string;
  /** null 表示新开一段对话。 */
  threadId: string | null;
  text: string;
  /**
   * 用户点名的文档，第一篇是网页正在显示的。接着原来的任务说时，只用来补充新点名的。
   * url 要先用 resolvePage 得到过 ready，否则不知道该用哪个账号。资料库里的本机文件只当资料读，不能改。
   */
  documents: ReadonlyArray<{ url: string } | { libraryId: string }>;
}

export interface AssistantDecision {
  taskId: string;
  cardId: string;
  digest: string;
  /**
   * 同意的编号，空数组表示都不做。plan 要列出全部不用单独打勾的项，再加上用户勾了的；extra、no-version、
   * restore 是勾了的；grant 是授权好的那几项，空数组表示不授权、接着做。
   */
  accepted: string[];
}
