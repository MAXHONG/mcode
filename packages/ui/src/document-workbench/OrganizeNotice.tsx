import { useState } from "react";
import { SparklesIcon } from "lucide-react";
import type { ILibraryService } from "@mcode/services";
import type { LibraryOverview } from "@mcode/shared";
import { TID_ASSISTANT_ORGANIZE } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import {
  canOrganizeLibraryDocument,
  LibraryModelDialog,
  libraryIssueText,
  useLibraryModelChoices,
  useLibraryOverview,
} from "@/library/index.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { useWorkbenchErrorToast } from "./workbenchErrors.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 一次查多少篇，也是一次交多少篇去整理。 */
const BATCH = 200;

/**
 * 只登记了标题的全部交给资料库整理，返回交了几篇。先把编号都查出来：交出去之后它们就不在这个列表里了。
 * 原文已经删除、停止同步或平台不给内容的不交，交了也只会变成“没有整理好”。
 */
async function organizeAll(library: ILibraryService): Promise<number> {
  const ids: string[] = [];
  for (let offset = 0; ; offset += BATCH) {
    const { items, total } = await library.listDocuments({
      status: "listed",
      limit: BATCH,
      offset,
    });
    ids.push(...items.filter(canOrganizeLibraryDocument).map((item) => item.id));
    if (items.length === 0 || offset + items.length >= total) break;
  }
  for (let start = 0; start < ids.length; start += BATCH)
    await library.rereadDocuments(ids.slice(start, start + BATCH));
  return ids.length;
}

/** 列表顶部的“AI 整理”：几篇没整理、会发给哪个模型。没有要整理的就不显示。 */
export function OrganizeNotice() {
  const { state, accept } = useLibraryOverview();
  return state.overview ? <OrganizeContent overview={state.overview} onSaved={accept} /> : null;
}

function OrganizeContent({
  overview,
  onSaved,
}: {
  overview: LibraryOverview;
  onSaved(overview: LibraryOverview): void;
}) {
  const { intl } = useMcodeIntl();
  const { text, counted } = useWorkbenchText();
  const { library } = useWorkbenchServices();
  const showError = useWorkbenchErrorToast();
  const [modelsOpen, setModelsOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const { counts, queue, settings } = overview;
  const { readerModel } = settings;
  const choices = useLibraryModelChoices(readerModel !== null && counts.listed > 0);
  const waiting = counts.queued + counts.reading;
  const paused = queue.state === "paused" && waiting > 0;
  const needsModel = readerModel === null || (queue.pauseReason?.startsWith("model-") ?? false);
  if (counts.listed === 0 && waiting === 0) return null;

  const start = async () => {
    if (!library || starting) return;
    setStarting(true);
    try {
      if ((await organizeAll(library)) === 0) toast(text("organize.nothing"), { variant: "info" });
    } catch (error) {
      showError("organize", error);
    } finally {
      setStarting(false);
    }
  };
  const line = paused
    ? libraryIssueText(intl, queue.pauseReason ?? "internal")
    : waiting > 0
      ? counted(counts.listed > 0 ? "organize.alsoRunning" : "organize.running", waiting)
      : readerModel === null
        ? text("organize.needsModel")
        : text("organize.model", { model: choices.describe(readerModel).label });

  return (
    <div
      className="mx-2 mb-2 flex shrink-0 flex-col gap-1.5 rounded-lg bg-surface p-2.5 text-ui-sm"
      data-testid={TID_ASSISTANT_ORGANIZE}
    >
      <p className="flex items-center gap-1.5 text-foreground">
        <SparklesIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">
          {counts.listed > 0 ? counted("organize.listed", counts.listed) : text("organize.title")}
        </span>
      </p>
      <p className="break-words text-foreground-subtle" role="status">
        {line}
      </p>
      {needsModel ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={() => setModelsOpen(true)}
        >
          {text(readerModel === null ? "model.choose" : "model.change")}
        </Button>
      ) : counts.listed > 0 ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={starting}
          onClick={() => void start()}
        >
          {text("organize.start")}
        </Button>
      ) : null}
      <LibraryModelDialog
        open={modelsOpen}
        onOpenChange={setModelsOpen}
        settings={settings}
        onSaved={onSaved}
      />
    </div>
  );
}
