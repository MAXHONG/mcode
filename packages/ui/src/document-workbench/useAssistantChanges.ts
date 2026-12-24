import { useMemo } from "react";
import {
  DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
  type IDocumentAssistantService,
} from "@mcode/services";
import type { AssistantChange } from "@mcode/shared";
import { useServiceQuery } from "@/panel-kit/index.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { reportWorkbenchFailure, type WorkbenchFailure } from "./workbenchErrors.js";

type ChangesSource = Parameters<IDocumentAssistantService["listChanges"]>[0];

/** 逐处的改动：某一次任务的、资料库里某一篇的，或计划里某一项要改的。source 为 null 时不读。 */
export function useAssistantChanges(source: ChangesSource | null) {
  const { assistant, broadcast } = useWorkbenchServices();
  const taskId = source && "taskId" in source ? source.taskId : null;
  const libraryId = source && "libraryId" in source ? source.libraryId : null;
  const itemId = source && "itemId" in source ? source.itemId : null;
  const load = useMemo(() => {
    if (!assistant) return null;
    if (taskId !== null) return () => assistant.listChanges({ taskId });
    if (itemId !== null) return () => assistant.listChanges({ itemId });
    return libraryId === null ? null : () => assistant.listChanges({ libraryId });
  }, [assistant, itemId, libraryId, taskId]);
  return useServiceQuery<AssistantChange[], WorkbenchFailure>(load, {
    broadcast,
    channel: DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
    active: true,
    report: (error) => reportWorkbenchFailure("list-changes", error),
  });
}
