import { useCallback, useState } from "react";
import { createUuid, type AssistantSendInput } from "@mcode/shared";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { reportWorkbenchFailure, type WorkbenchFailure } from "./workbenchErrors.js";
import { useDraft, useMentions, useWorkbenchMemory, type SendAttempt } from "./workbenchMemory.js";

function isSame(attempt: SendAttempt, input: Omit<AssistantSendInput, "requestId">): boolean {
  return (
    attempt.threadId === input.threadId &&
    attempt.text === input.text &&
    JSON.stringify(attempt.documents) === JSON.stringify(input.documents)
  );
}

export interface Composer {
  sending: boolean;
  failure: WorkbenchFailure | null;
  dismissFailure(): void;
  /** 发出一句话，成功后返回 true。 */
  send(text: string, documents: AssistantSendInput["documents"]): Promise<boolean>;
}

/** 把用户的话发给任务。没有得到回答时保留原话和编号，再点一次不会变成两句。 */
export function useComposer(threadId: string | null, onSent: () => Promise<void>): Composer {
  const { assistant } = useWorkbenchServices();
  const [, setThread] = useWorkbenchMemory("thread", undefined);
  const [attempt, setAttempt] = useWorkbenchMemory("attempt", null);
  const [draft, setDraft] = useDraft(threadId);
  const [, setMentions] = useMentions(threadId);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<WorkbenchFailure | null>(null);

  const send = useCallback<Composer["send"]>(
    async (text, documents) => {
      if (!assistant || sending) return false;
      const input = { threadId, text, documents };
      const current =
        attempt && isSame(attempt, input) ? attempt : { ...input, requestId: createUuid() };
      setAttempt(current);
      setSending(true);
      setFailure(null);
      try {
        const task = await assistant.send(current);
        setAttempt(null);
        // 卡片上的按钮也能替用户说一句话，那时输入框里写了一半的要留着。
        if (draft.trim() === text) {
          setDraft("");
          setMentions([]);
        }
        // 等结果时用户可能已经切到别的对话，不拉回来。
        if (threadId === null)
          setThread((now) => (now === null || now === undefined ? task.threadId : now));
        await onSent();
        return true;
      } catch (error) {
        const reason = reportWorkbenchFailure("send", error);
        if (reason.kind !== "disconnected") setAttempt(null);
        setFailure(reason);
        return false;
      } finally {
        setSending(false);
      }
    },
    [
      assistant,
      attempt,
      draft,
      onSent,
      sending,
      setAttempt,
      setDraft,
      setMentions,
      setThread,
      threadId,
    ],
  );
  const dismissFailure = useCallback(() => setFailure(null), []);
  return { sending, failure, dismissFailure, send };
}
