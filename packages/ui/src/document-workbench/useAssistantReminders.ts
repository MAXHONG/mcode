import { useEffect, useRef } from "react";
import { DOCUMENT_ASSISTANT_BROADCAST_CHANNEL } from "@mcode/services";
import type { AssistantThreadSummary } from "@mcode/shared";
import { subscribeServiceChanges } from "@/panel-kit/index.js";
import type { AssistantReminder, UseAssistantReminders } from "./contract.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { reportWorkbenchFailure } from "./workbenchErrors.js";

const MAX_THREADS = 50;
/** 晚两秒通知没有影响，正在改时不用跟着每一步重读。 */
const INTERVAL_MS = 2_000;

function reminderKindOf({ state }: AssistantThreadSummary): AssistantReminder["kind"] | null {
  if (state === "waiting") return "decision";
  return state === "done" || state === "stopped" ? "finished" : null;
}

/**
 * 记着每段对话上次的状态，变成等决定或做完时提醒。第一次读到的是以前的，不提醒；
 * 工作台开着时用户自己看得见，只记不提醒。
 */
export const useAssistantReminders: UseAssistantReminders = ({ workbenchOpen, remind }) => {
  const { assistant, broadcast } = useWorkbenchServices();
  const latest = useRef({ workbenchOpen, remind });
  latest.current = { workbenchOpen, remind };

  useEffect(() => {
    if (!assistant || !broadcast) return;
    let disposed = false;
    let reading = false;
    let again = false;
    let known: Map<string, AssistantReminder["kind"] | null> | null = null;

    const read = async () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        const threads = await assistant.listThreads({ limit: MAX_THREADS });
        if (disposed) return;
        const next = new Map(threads.map((thread) => [thread.id, reminderKindOf(thread)]));
        const previous = known;
        known = next;
        if (previous === null || latest.current.workbenchOpen) return;
        for (const kind of ["decision", "finished"] as const) {
          const count = [...next].filter(
            ([id, now]) => now === kind && previous.get(id) !== kind,
          ).length;
          if (count > 0) latest.current.remind({ kind, count });
        }
      } catch (error) {
        reportWorkbenchFailure("reminders", error);
      } finally {
        reading = false;
        if (again && !disposed) {
          again = false;
          void read();
        }
      }
    };

    void read();
    const unsubscribe = subscribeServiceChanges(
      broadcast,
      DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
      () => void read(),
      INTERVAL_MS,
    );
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [assistant, broadcast]);
};
