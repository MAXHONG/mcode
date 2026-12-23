import { useMemo, useState } from "react";
import { BookOpenTextIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import type { LibraryPoint, LibraryPointEdit } from "@mcode/shared";
import {
  TID_LIBRARY_POINT,
  TID_LIBRARY_POINTS,
  TID_LIBRARY_POINT_ADD,
  TID_LIBRARY_POINT_ORIGINAL,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { LibraryIconButton } from "./LibraryParts.js";
import { LibraryPointEditor, type LibraryPointDraft } from "./LibraryPointEditor.js";

const NEW_POINT = "new";

/** 按章节归在一起，保持服务返回的顺序（原文顺序）；手写的要点没有章节，放在最后。 */
function groupBySection(points: readonly LibraryPoint[]) {
  const groups = new Map<string | null, LibraryPoint[]>();
  for (const point of points) {
    const group = groups.get(point.section);
    if (group) group.push(point);
    else groups.set(point.section, [point]);
  }
  const manual = groups.get(null);
  if (manual) {
    groups.delete(null);
    groups.set(null, manual);
  }
  return [...groups];
}

export function LibraryPointList({
  documentId,
  points,
  onEdit,
  onOpenOriginal,
}: {
  documentId: string;
  points: readonly LibraryPoint[];
  onEdit: (edit: LibraryPointEdit) => Promise<boolean>;
  onOpenOriginal: (anchor: string) => void;
}) {
  const { intl } = useMcodeIntl();
  const requestConfirmation = useConfirmDialog();
  const [editingId, setEditingId] = useState<string | null>(null);
  const groups = useMemo(() => groupBySection(points), [points]);
  const text = (id: string) => intl.formatMessage({ id: `library.point.${id}` });

  const save = async (pointId: string | null, draft: LibraryPointDraft) => {
    const saved = await onEdit({ kind: "save", documentId, pointId, ...draft });
    if (saved) setEditingId(null);
    return saved;
  };
  const remove = async (point: LibraryPoint) => {
    const confirmed = await requestConfirmation({
      title: text("removeTitle"),
      description: text("removeDescription"),
      confirmLabel: intl.formatMessage({ id: "common.delete" }),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      confirmVariant: "destructive",
    });
    if (confirmed) await onEdit({ kind: "remove", documentId, pointId: point.id });
  };

  return (
    <section className="flex flex-col gap-3" data-testid={TID_LIBRARY_POINTS}>
      <div className="flex items-center gap-2">
        <h3 className="text-ui-base font-semibold text-foreground">{text("title")}</h3>
        <span className="text-ui-sm tabular-nums text-foreground-subtle">{points.length}</span>
        <Button
          type="button"
          variant="outline"
          className="ml-auto"
          data-testid={TID_LIBRARY_POINT_ADD}
          onClick={() => setEditingId(NEW_POINT)}
        >
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          {text("add")}
        </Button>
      </div>
      {editingId === NEW_POINT ? (
        <LibraryPointEditor
          point={null}
          onCancel={() => setEditingId(null)}
          onSave={(draft) => save(null, draft)}
        />
      ) : null}
      {points.length === 0 && editingId !== NEW_POINT ? (
        <p className="text-ui-sm text-foreground-subtle">{text("empty")}</p>
      ) : null}
      {groups.map(([section, items]) => (
        <div key={section ?? ""} className="flex flex-col gap-1">
          <h4 className="text-ui-sm font-medium text-foreground-subtle">
            {section ?? text("noSection")}
          </h4>
          <ul className="flex flex-col">
            {items.map((point) => (
              <li
                key={point.id}
                className="border-b border-border py-2 last:border-b-0"
                data-testid={TID_LIBRARY_POINT}
              >
                {editingId === point.id ? (
                  <LibraryPointEditor
                    point={point}
                    onCancel={() => setEditingId(null)}
                    onSave={(draft) => save(point.id, draft)}
                  />
                ) : (
                  <PointRow
                    point={point}
                    onEdit={() => setEditingId(point.id)}
                    onRemove={() => void remove(point)}
                    onOpenOriginal={
                      point.anchor === null ? null : () => onOpenOriginal(point.anchor!)
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function PointRow({
  point,
  onEdit,
  onRemove,
  onOpenOriginal,
}: {
  point: LibraryPoint;
  onEdit: () => void;
  onRemove: () => void;
  onOpenOriginal: (() => void) | null;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `library.point.${id}` });
  const meta = [
    point.date?.text,
    point.department,
    point.edited ? intl.formatMessage({ id: "library.field.edited" }) : null,
  ].filter((value): value is string => Boolean(value));
  return (
    <div className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="whitespace-pre-wrap break-words leading-relaxed text-foreground">
          {point.text}
        </p>
        {meta.length > 0 ? (
          <span className="text-ui-sm text-foreground-subtle">{meta.join(" · ")}</span>
        ) : null}
      </div>
      <div className="flex shrink-0">
        {onOpenOriginal ? (
          <LibraryIconButton
            label={text("original")}
            icon={BookOpenTextIcon}
            data-testid={TID_LIBRARY_POINT_ORIGINAL}
            onClick={onOpenOriginal}
          />
        ) : null}
        <LibraryIconButton label={text("edit")} icon={PencilIcon} onClick={onEdit} />
        <LibraryIconButton
          label={text("remove")}
          icon={Trash2Icon}
          className="hover:text-destructive"
          onClick={onRemove}
        />
      </div>
    </div>
  );
}
