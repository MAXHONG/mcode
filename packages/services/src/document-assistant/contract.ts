import {
  ServiceChannels,
  type AssistantChange,
  type AssistantDecision,
  type AssistantRows,
  type AssistantSendInput,
  type AssistantTask,
  type AssistantThread,
  type AssistantThreadSummary,
} from "@mcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/** 任务、卡片、对话、最近打开，或本机记着的“AI 改过”有变化时广播，只表示“请重新读取”，不带内容。 */
export const DOCUMENT_ASSISTANT_BROADCAST_CHANNEL = "state:document-assistant";

/**
 * 公司文档助手的对话和任务。同意只来自 decide，不来自模型的输出；手机远控不提供。
 * 平台和任务的失败抛 ConnectorError，模型的抛 LibraryError，message 都只含错误码。
 * 除特别写明的以外，方法都只改库、不等网络，进展靠广播后重新读取。任务所处的状态不能这样做时抛 conflict。
 */
export interface IDocumentAssistantService {
  getThread(input: { threadId: string }): Promise<AssistantThread | null>;
  /**
   * 最近的在前。给了 libraryId 时只列用到或改过这一篇的；给了 url 时只列点名过这个网址对应的文档的，同一篇的几种
   * 网址都算，不联网。
   */
  listThreads(input: {
    libraryId?: string;
    url?: string;
    limit: number;
  }): Promise<AssistantThreadSummary[]>;
  /** 正在做的先停下。本机保存的原值一起删除，之后不能再逐处退回，界面先问一次。 */
  removeThread(input: { threadId: string }): Promise<void>;

  /**
   * 用户说的话。没有任务或上一个已经 done 时新开一个；reading、running 时在下一步之前生效；waiting 时算
   * 回答或改计划，旧卡片作废，只说“好的”这类话（isApprovalText）时卡片留着，等用户点；stopped 时算补充
   * 要求，先核对没有结果的，再重新出计划。
   * 同一个 requestId 重复调用返回已有结果。没有指定模型时抛 model-not-selected，没有连接过能改文档的
   * 账号时抛 signed-out，点名的文档不知道该用哪个账号时抛 invalid-request（一个登录着的都没有时抛
   * signed-out），都是什么都不存；
   * 正在退回、退到一半停住，或另一个窗口正好也在说话时抛 busy。
   */
  send(input: AssistantSendInput): Promise<AssistantTask>;
  /**
   * 用户在卡片上点了按钮。卡片已经处理过、digest 不一致或编号不认识时抛 conflict，界面重新读取；
   * 还缺授权时抛 permission-missing，别的任务正在改同一篇时抛 busy，这两种情况卡片留着，可以再点。
   */
  decide(input: AssistantDecision): Promise<AssistantTask>;
  /**
   * 做完手上这一次平台请求再停，返回时可能还没有停住（stopping）。已经停住或做完时什么都不做。
   * forGood 只用于 stopped：剩下的不做了（正在退回的不退了），任务变成 done。不联网，没有结果的留给用户
   * 自己看。已经 done 时什么都不做。
   */
  stop(input: { taskId: string; forGood?: true }): Promise<AssistantTask>;
  /** 只用于 stopped。先核对没有结果的，再从剩下的接着做；同意超过 24 小时的回到 reading 重新出计划。 */
  resume(input: { taskId: string }): Promise<AssistantTask>;
  /**
   * 只用于 done 和 stopped。values 把 AI 改过、之后没有人动过的地方写回原值，点了就做；
   * version 先查有没有别人改过，再出一张 restore 卡片，选了才做。结果不确定的地方不退。
   * changeIds 只和 values 一起用，只退这几处；AI 后来又写过同一处的一起退。这时任务要是 done，其中有
   * 一处退不了（AssistantChange.undoable）就抛 conflict。
   * 没有能退的抛 conflict，正在改同一篇的别的任务还没结束抛 busy。
   */
  undo(input: {
    requestId: string;
    taskId: string;
    way: "values" | "version";
    changeIds?: string[];
  }): Promise<AssistantTask>;

  /** 只保存在做任务的进程里；重启后或在另一个进程里为 null，用户可以重新筛。 */
  getRows(input: { rowsId: string }): Promise<AssistantRows | null>;
  /**
   * 按做的顺序。给 itemId 时是计划里这一项的每一处：还在等用户决定时，会写的是 ready，已经知道写不了的是
   * skipped。给 libraryId 时是 AI 对这一篇的全部改动，最近的在前，最多 500 处。
   */
  listChanges(
    input: { taskId: string } | { itemId: string } | { libraryId: string },
  ): Promise<AssistantChange[]>;
  /**
   * 状态不确定的，用户到平台里看过之后告诉结果，可以一次说明几处。正在退回的处，applied 说的是退回
   * 有没有写成。已经有结果的跳过。
   */
  resolveChanges(input: { changeIds: string[]; applied: boolean }): Promise<void>;
  /**
   * 删除本机保存的改动前后内容，之后不能逐处退回，没做完的只能重新出计划。正在做的任务抛 busy；all 时跳过
   * 正在做的。
   */
  clearOriginals(input: { taskId: string } | { all: true }): Promise<void>;
}

export const IDocumentAssistantService = createServiceDescriptor<IDocumentAssistantService>(
  ServiceChannels.DocumentAssistant,
);
