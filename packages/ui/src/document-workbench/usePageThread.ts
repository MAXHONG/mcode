import { useCallback, useEffect, useRef } from "react";
import {
  isSameCompanySiteDocument,
  type AssistantThread,
  type AssistantThreadSummary,
} from "@mcode/shared";
import type { ThreadList } from "./ThreadMenu.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { reportWorkbenchFailure } from "./workbenchErrors.js";
import { useDraft, useMentions, useWorkbenchMemory } from "./workbenchMemory.js";

const MAX_THREADS = 50;
/** 这么久以内说过话的接着显示，再早的从新对话开始。 */
const RECENT_MS = 24 * 60 * 60 * 1000;

const isRecent = ({ updatedAt }: AssistantThreadSummary) => Date.now() - updatedAt < RECENT_MS;
const isUnfinished = ({ state }: AssistantThreadSummary) => state !== null && state !== "done";

/** AI 自己找来参考的文档，用户没有点名过；从对话里点开它，仍然是这一段。 */
const usesPage = (thread: AssistantThread | null, pageUrl: string) =>
  thread?.tasks.some(({ documents }) =>
    documents.some(({ url }) => url !== null && isSameCompanySiteDocument(url, pageUrl)),
  ) ?? false;

/**
 * 现在显示哪一段对话。换到另一篇文档时跟着换：这一篇不久前说过话的接着显示，没有就开新的；别的对话里没做完的
 * 留着，放在 unfinished 里给入口回去。只在换文档那一下选一次，之后用户自己挑了哪段就是哪段。
 */
export function usePageThread(
  pageUrl: string | null,
  threads: ThreadList,
): {
  threadId: string | null;
  openThread(threadId: string | null): void;
  /** 另一段还没做完的对话，最近的一段。 */
  unfinished: AssistantThreadSummary | null;
  /** 刚换到另一篇，还没有定下来接着用哪一段：眼前的可能是上一篇的，先不能发。 */
  choosing: boolean;
} {
  const { assistant } = useWorkbenchServices();
  const [remembered, setThread] = useWorkbenchMemory("thread", undefined);
  const [threadUrl, setThreadUrl] = useWorkbenchMemory("threadUrl", null);
  const [, setPageChoice] = useWorkbenchMemory("pageChoice", null);
  const [newDraft] = useDraft(null);
  const [newMentions] = useMentions(null);
  const threadId = remembered ?? null;
  const openThread = useCallback(
    (id: string | null) => {
      setThread(id);
      setPageChoice(null);
    },
    [setPageChoice, setThread],
  );

  // 刚打开、刷新或重启以后，回到没做完的那一段；都做完了就回到不久前说过话的，不然像是丢了。
  useEffect(() => {
    if (remembered !== undefined || pageUrl || !threads.data) return;
    setThread((threads.data.find(isUnfinished) ?? threads.data.find(isRecent))?.id ?? null);
  }, [pageUrl, remembered, setThread, threads.data]);

  const isAnotherPage =
    pageUrl !== null && !(threadUrl && isSameCompanySiteDocument(threadUrl, pageUrl));
  // 新对话里正在写的话、点名的文档跟着走，不因为打开另一篇就不见了。
  const isWriting = threadId === null && (newDraft !== "" || newMentions.length > 0);
  const latest = useRef({ threadId, isWriting });
  latest.current = { threadId, isWriting };
  useEffect(() => {
    if (!assistant || !isAnotherPage) return;
    let disposed = false;
    const choose = async () => {
      const current = latest.current.threadId;
      const [found, thread] = await Promise.all([
        assistant.listThreads({ url: pageUrl, limit: MAX_THREADS }),
        current ? assistant.getThread({ threadId: current }) : null,
      ]);
      if (disposed) return;
      setThreadUrl(pageUrl);
      // 等的时候用户自己换了一段。
      if (latest.current.threadId !== current || latest.current.isWriting) return;
      if (found.some(({ id }) => id === current) || usesPage(thread, pageUrl)) return;
      openThread(found.find(isRecent)?.id ?? null);
    };
    choose().catch((error: unknown) => {
      reportWorkbenchFailure("choose-thread", error);
      if (disposed) return;
      // 没有查到这一篇说过什么：开新的，不能留着上一篇的对话，也不能一直发不出去。
      setThreadUrl(pageUrl);
      if (!latest.current.isWriting) openThread(null);
    });
    return () => {
      disposed = true;
    };
  }, [assistant, isAnotherPage, openThread, pageUrl, setThreadUrl]);

  return {
    threadId,
    openThread,
    unfinished:
      threads.data?.find((summary) => summary.id !== threadId && isUnfinished(summary)) ?? null,
    choosing: assistant !== null && isAnotherPage && threadId !== null,
  };
}
