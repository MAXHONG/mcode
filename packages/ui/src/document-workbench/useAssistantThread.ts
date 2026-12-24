import { useEffect, useMemo, useState } from "react";
import {
  CONNECTORS_BROADCAST_CHANNEL,
  DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
} from "@mcode/services";
import type { AssistantTask, AssistantThread } from "@mcode/shared";
import { subscribeServiceChanges, useServiceQuery, type ServiceQuery } from "@/panel-kit/index.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { reportWorkbenchFailure, type WorkbenchFailure } from "./workbenchErrors.js";

/** 收不到广播时（别的进程在做，或断线了）隔多久重读一次。 */
const REPEAT_MS = 3_000;

export function useAssistantThread(
  threadId: string | null,
): ServiceQuery<AssistantThread | null, WorkbenchFailure> {
  const { assistant, broadcast } = useWorkbenchServices();
  const [repeating, setRepeating] = useState(false);
  const load = useMemo(
    () => (assistant && threadId ? () => assistant.getThread({ threadId }) : null),
    [assistant, threadId],
  );
  const query = useServiceQuery<AssistantThread | null, WorkbenchFailure>(load, {
    broadcast,
    channel: DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
    active: true,
    repeatMs: repeating ? REPEAT_MS : undefined,
    report: (error) => reportWorkbenchFailure("get-thread", error),
  });
  const unfinished = unfinishedTasks(query.data);
  const outOfReach =
    query.issue?.kind === "disconnected" || unfinished.some((task) => task.handledElsewhere);
  // 断线期间的广播会丢：连上后还在做的，一直重读到做完，不然进度会停在半路。
  const catchingUp =
    repeating && unfinished.some((task) => task.state === "reading" || task.state === "running");
  const repeat = outOfReach || catchingUp;
  useEffect(() => setRepeating(repeat), [repeat]);
  return query;
}

/** 还没有结束的任务，早的在前。通常只有一个；退回更早的任务时可能有两个。 */
export function unfinishedTasks(thread: AssistantThread | null): AssistantTask[] {
  return thread?.tasks.filter((task) => task.state !== "done") ?? [];
}

/** 在别处登录或授权好了：连接的广播不会触发工作台重读，等的时候自己听。 */
export function useRefreshOnSignIn(waiting: boolean, refresh: () => void): void {
  const { broadcast } = useWorkbenchServices();
  useEffect(() => {
    if (!waiting || !broadcast) return;
    return subscribeServiceChanges(broadcast, CONNECTORS_BROADCAST_CHANNEL, refresh, 1_000);
  }, [broadcast, refresh, waiting]);
}
