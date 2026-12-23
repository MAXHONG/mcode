import type { AgentAnswerState } from "@mcode/shared";
import type { RemoteReply } from "#src/connectors/messages.js";

/** 从回复现在的样子判断答到哪里了（收件箱 Spec 第 8 节）。时长都按秒算。 */

/** 回复这么久没有变化才算说完。平台说已经完成的也等一下，它可能接着发下一条。 */
const QUIET_SECONDS = 8;
const NO_REPLY_SECONDS = 90;

export type AnswerState = Exclude<AgentAnswerState, "sending" | "send-unknown" | "send-failed">;

export interface AnswerProgress {
  replies: readonly RemoteReply[];
  /** 提问到现在。 */
  waited: number;
  /** 回复有多久没有变化。 */
  quiet: number;
}

/** 答完了，或出错停下了，不会再有这个问题的回复。 */
export function isFinished(state: AnswerState): boolean {
  return state === "answered" || state === "looks-answered" || state === "failed";
}

/** settled 表示不用再查了。 */
export function judgeAnswer({ replies, waited, quiet }: AnswerProgress): {
  state: AnswerState;
  settled: boolean;
} {
  const last = replies.at(-1);
  if (!last) return { state: waited >= NO_REPLY_SECONDS ? "no-reply" : "waiting", settled: false };
  // 等用户确认、还在生成的，后面跟着别的消息也仍然是没有答完。
  const pending = (progress: RemoteReply["progress"]) =>
    replies.some((reply) => reply.progress === progress);
  if (pending("needs-confirm")) return { state: "needs-confirm", settled: false };
  if (pending("running")) return { state: "answering", settled: false };
  const settled = quiet >= QUIET_SECONDS;
  if (last.progress === null) return { state: settled ? "looks-answered" : "answering", settled };
  return { state: last.progress === "finished" ? "answered" : "failed", settled };
}
