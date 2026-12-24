import { TriangleAlertIcon } from "lucide-react";
import type { AssistantDocument, AssistantNotice } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { useConnectorAccountName, useConnectorGrantNames } from "@/connectors/index.js";
import { useLibraryModelChoices } from "@/library/index.js";
import { useUngranted, type Ungranted } from "./useUngranted.js";
import { useWorkbenchText } from "./workbenchText.js";

type NoticeOf<Kind extends AssistantNotice["kind"]> = Extract<AssistantNotice, { kind: Kind }>;

interface NoticeLine {
  key: string;
  text: string;
  warning?: boolean;
  action?: { label: string; run(): void };
}

/** 能不能开始、哪一样不会做、什么收不回来、怎么退回。放在按钮旁边，内容再长也一直看得见。 */
export function StartNotices({
  notices,
  documents,
  onGrant,
  onOpenThread,
}: {
  notices: readonly AssistantNotice[];
  documents: readonly AssistantDocument[];
  /** 出计划时有几篇还没有授权所以没读；不是出计划的卡片为 null。 */
  onGrant: ((ungranted: Ungranted) => void) | null;
  onOpenThread(threadId: string): void;
}) {
  const { text, counted, list, title, documentTitle } = useWorkbenchText();
  const grantNames = useConnectorGrantNames();
  const ungranted = useUngranted()(onGrant ? documents : []);
  const undoText = useUndoText();
  const undo = noticesOf(notices, "undo");
  const whole = noticesOf(notices, "whole-undo");
  return (
    <NoticeList
      lines={[
        ...noticesOf(notices, "in-use").map(({ document, threadId }) => ({
          key: `in-use:${document}`,
          text: text("notice.inUse", { title: documentTitle(documents, document) }),
          warning: true,
          action: { label: text("notice.openThread"), run: () => onOpenThread(threadId) },
        })),
        ...ungranted.map((item) => ({
          key: `ungranted:${item.key}`,
          text: text("notice.ungranted", {
            titles: list(item.documents.map((d) => title(d.title))),
          }),
          warning: true,
          action: { label: item.label, run: () => onGrant?.(item) },
        })),
        ...noticesOf(notices, "needs-grant").map(({ connector, accountId, grants, reviewing }) => ({
          key: `needs-grant:${accountId}`,
          text: text(reviewing ? "notice.reviewing" : "notice.needsGrant", {
            grants: grantNames(connector, grants) ?? text("notice.editing"),
          }),
          warning: true,
        })),
        ...(noticesOf(notices, "first-time").length > 0
          ? [{ key: "first-use", text: text("notice.firstUse"), warning: true }]
          : []),
        ...noticesOf(notices, "replaces-plan").map(({ places }) => ({
          key: "replaces-plan",
          text: counted("notice.replacesPlan", places),
          warning: true,
        })),
        ...noticesOf(notices, "cannot-sort").map(({ document }) => ({
          key: `cannot-sort:${document}`,
          text: text("notice.cannotSort", { title: documentTitle(documents, document) }),
          warning: true,
        })),
        ...noticesOf(notices, "notifies").map(({ comments }) => ({
          key: "notifies",
          text: counted("notice.notifies", comments),
          warning: true,
        })),
        ...whole.map(({ document }) => ({
          key: `whole-undo:${document}`,
          text: text("notice.wholeUndo", { title: documentTitle(documents, document) }),
          warning: true,
        })),
        ...noticesOf(notices, "takes-minutes").map(({ minutes }) => ({
          key: "takes-minutes",
          text: counted("notice.takesMinutes", minutes),
        })),
        ...(undo[0] && sameUndo(undo)
          ? [{ key: "undo", text: undoText(undo[0], whole.length > 0) }]
          : []),
        ...noticesOf(notices, "undo-loses").map(({ document, what }) => ({
          key: `undo-loses:${document}`,
          text: text("notice.undoLoses", {
            title: documentTitle(documents, document),
            losses: list(what.map((loss) => text(`loss.${loss}`))),
          }),
          warning: true,
        })),
      ]}
    />
  );
}

/** 计划下面的几行说明：要留意的在前，用了哪些资料、谁来改、用哪个模型在后。 */
export function PlanNotices({
  notices,
  documents,
  sources,
}: {
  notices: readonly AssistantNotice[];
  documents: readonly AssistantDocument[];
  sources: readonly string[];
}) {
  const { text, counted, title, list, documentTitle } = useWorkbenchText();
  const accountName = useConnectorAccountName();
  const undoText = useUndoText();
  const model = noticesOf(notices, "model")[0];
  const choices = useLibraryModelChoices(model !== undefined);
  const nameOf = (document: number) => documentTitle(documents, document);
  const firstTime = noticesOf(notices, "first-time").length > 0;
  const undo = noticesOf(notices, "undo");
  const accounts = new Map(
    noticesOf(notices, "identity").map(({ accountId, unverified }) => [accountId, unverified]),
  );
  const names = [...accounts].flatMap(([accountId, unverified]) => {
    const name = accountName(accountId)?.full;
    if (!name) return [];
    return [unverified ? text("notice.unverified", { name }) : name];
  });
  // 正在改的这几篇当然会用到，只写别的。
  const targets = new Set(
    documents.filter(({ role }) => role === "target").map((item) => item.title),
  );
  const references = sources.filter((source) => !targets.has(source));
  return (
    <NoticeList
      lines={[
        ...noticesOf(notices, "incomplete").map(({ document }) => ({
          key: `incomplete:${document}`,
          text: text("notice.incomplete", { title: nameOf(document) }),
          warning: true,
        })),
        ...noticesOf(notices, "limited").map(({ places }) => ({
          key: "limited",
          text: counted("notice.limited", places),
          warning: true,
        })),
        ...noticesOf(notices, "affects-everyone").map(({ document }) => ({
          key: `affects-everyone:${document}`,
          text: text("notice.affectsEveryone", { title: nameOf(document) }),
          warning: true,
        })),
        ...noticesOf(notices, "below-total").map(({ document }) => ({
          key: `below-total:${document}`,
          text: text("notice.belowTotal", { title: nameOf(document) }),
          warning: true,
        })),
        ...noticesOf(notices, "total-skips-rows").map(({ document }) => ({
          key: `total-skips-rows:${document}`,
          text: text("notice.totalSkipsRows", { title: nameOf(document) }),
          warning: true,
        })),
        ...(references.length > 0
          ? [
              {
                key: "sources",
                text: text("notice.sources", { titles: list(references.map(title)) }),
              },
            ]
          : []),
        ...(names.length > 0
          ? [{ key: "identity", text: text("notice.identity", { names: list(names) }) }]
          : []),
        ...(model
          ? [
              {
                key: "model",
                text: text(firstTime ? "notice.firstTime" : "notice.model", {
                  model: choices.describe(model.model).label,
                }),
              },
            ]
          : []),
        ...(sameUndo(undo)
          ? []
          : undo.map((notice) => ({
              key: `undo:${notice.document}`,
              text: text("notice.forDocument", {
                title: nameOf(notice.document),
                text: undoText(notice),
              }),
            }))),
      ]}
    />
  );
}

function NoticeList({ lines }: { lines: readonly NoticeLine[] }) {
  if (lines.length === 0) return null;
  return (
    <ul className="flex min-w-0 flex-col gap-1.5">
      {lines.map(({ key, text, warning, action }) =>
        warning ? (
          <li
            key={key}
            className="flex min-w-0 items-start gap-1.5 text-ui-sm text-warning-surface-foreground"
          >
            <TriangleAlertIcon className="mt-1 size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{text}</span>
            {action ? (
              <Button type="button" variant="outline" size="sm" onClick={action.run}>
                {action.label}
              </Button>
            ) : null}
          </li>
        ) : (
          <li key={key} className="min-w-0 text-ui-sm break-words text-foreground-subtle">
            {text}
          </li>
        ),
      )}
    </ul>
  );
}

function noticesOf<Kind extends AssistantNotice["kind"]>(
  notices: readonly AssistantNotice[],
  kind: Kind,
): Array<NoticeOf<Kind>> {
  return notices.filter((notice): notice is NoticeOf<Kind> => notice.kind === kind);
}

/** 几篇的退回办法一样时只写一行，不写是哪一篇。 */
function sameUndo(notices: ReadonlyArray<NoticeOf<"undo">>): boolean {
  return new Set(notices.map(({ way, keptDays }) => `${way}:${keptDays}`)).size <= 1;
}

function useUndoText() {
  const { text, counted } = useWorkbenchText();
  /** partly：前面刚写过有的改动不能单独退回，这一行就不能再说都可以。 */
  return ({ way, keptDays }: NoticeOf<"undo">, partly = false) => {
    if (way === "values") return text("notice.undoValues");
    if (partly)
      return keptDays === null
        ? text("notice.undoOthers")
        : counted("notice.undoOthersDays", keptDays);
    return keptDays === null
      ? text("notice.undoVersion")
      : counted("notice.undoVersionDays", keptDays);
  };
}
