import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IDocumentAssistantService } from "@mcode/services";
import { createUuid, type AssistantCard, type AssistantTask } from "@mcode/shared";
import { captureFocusOrigin, returnFocus, type FocusOrigin } from "@/panel-kit/index.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { useWorkbenchErrorToast, workbenchFailureOf } from "./workbenchErrors.js";

export interface TaskActions {
  /** 正在等结果的操作；这期间按钮都不能再点。 */
  pending: boolean;
  decide(task: AssistantTask, card: AssistantCard, accepted: readonly string[]): void;
  stop(task: AssistantTask): void;
  resume(task: AssistantTask): void;
  finish(task: AssistantTask): void;
  /** 给了 changeIds 时只退这几处。 */
  undo(task: AssistantTask, way: "values" | "version", changeIds?: string[]): void;
  resolveChanges(changeIds: string[], applied: boolean): void;
  clearOriginals(task: AssistantTask): void;
}

/** 卡片和结果上的按钮。做完或失败都重新读一次：别的窗口可能先点过了。 */
export function useTaskActions(refresh: () => Promise<void>): TaskActions {
  const { assistant } = useWorkbenchServices();
  const showError = useWorkbenchErrorToast();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [origin, setOrigin] = useState<FocusOrigin | null>(null);
  // 点完之后卡片会消失，键盘焦点要有地方去。
  useEffect(() => returnFocus(origin), [origin]);
  // 退回没有得到回答时，再点用同一个编号，不会退两次。
  const undoRequests = useRef(new Map<string, string>());

  const run = useCallback(
    async (action: string, work: (service: IDocumentAssistantService) => Promise<unknown>) => {
      if (!assistant || busy.current) return;
      const from = captureFocusOrigin();
      busy.current = true;
      setPending(true);
      try {
        await work(assistant);
      } catch (error) {
        showError(action, error);
      }
      await refresh();
      busy.current = false;
      setPending(false);
      setOrigin(from);
    },
    [assistant, refresh, showError],
  );

  return useMemo(
    () => ({
      pending,
      decide: (task, card, accepted) =>
        void run("decide", (service) =>
          service.decide({
            taskId: task.id,
            cardId: card.id,
            digest: card.digest,
            accepted: [...accepted],
          }),
        ),
      stop: (task) => void run("stop", (service) => service.stop({ taskId: task.id })),
      resume: (task) => void run("resume", (service) => service.resume({ taskId: task.id })),
      finish: (task) =>
        void run("finish", (service) => service.stop({ taskId: task.id, forGood: true })),
      undo: (task, way, changeIds) =>
        void run("undo", async (service) => {
          const key = [task.id, way, ...(changeIds ?? [])].join(":");
          const requestId = undoRequests.current.get(key) ?? createUuid();
          undoRequests.current.set(key, requestId);
          try {
            await service.undo({
              requestId,
              taskId: task.id,
              way,
              ...(changeIds ? { changeIds } : {}),
            });
            undoRequests.current.delete(key);
          } catch (error) {
            if (workbenchFailureOf(error).kind !== "disconnected") undoRequests.current.delete(key);
            throw error;
          }
        }),
      resolveChanges: (changeIds, applied) =>
        void run("resolve-changes", (service) => service.resolveChanges({ changeIds, applied })),
      clearOriginals: (task) =>
        void run("clear-originals", (service) => service.clearOriginals({ taskId: task.id })),
    }),
    [pending, run],
  );
}
