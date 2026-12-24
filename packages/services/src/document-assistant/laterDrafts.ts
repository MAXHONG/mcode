import type { EditValue } from "#src/connectors/editingData.js";
import { shownValue } from "./changeShape.js";
import type { LabeledBlock, OpenDocument } from "./documentBook.js";
import { cellSpot, type DraftResult } from "./draftItems.js";
import { type GridColumn, type GridSnapshot, type LabeledRow, targetOf } from "./gridSnapshot.js";
import { ToolInputError } from "./toolInput.js";

/** 一次写请求大约能写这么多行，只用来估时间。 */
const ROWS_PER_REQUEST = 10;

/** 同意以后才写内容的一项：现在只有位置、写法和一两处样例。样例存下来，开始以后照样写进去，不再问模型。 */
interface Later<Place, Sample> {
  document: OpenDocument;
  /** 用一句话说明这一项。 */
  text: string;
  how: string;
  chosen: readonly Place[];
  samples: ReadonlyArray<{ label: string; sample: Sample }>;
}

export function rowsLater({
  document,
  text,
  how,
  chosen,
  samples: given,
  snapshot,
  columns,
}: Later<LabeledRow, Readonly<Record<string, EditValue>>> & {
  snapshot: GridSnapshot;
  columns: readonly GridColumn[];
}): DraftResult {
  const samples = sampleTargets(given, chosen, "行");
  for (const { sample } of samples)
    if (
      Object.keys(sample).length !== columns.length ||
      !columns.every(({ id }) => sample[id] && sample[id].kind !== "empty")
    )
      throw new ToolInputError("样例要把 columns 里的每一列都写上，不写别的列。");
  const written = new Map(samples.map(({ target, sample }) => [target, sample]));
  return onlyDraft({
    document,
    action: "set-values",
    text,
    gridId: snapshot.grid.id,
    grid: snapshot.grid.name,
    columns: columns.map(({ id }) => id),
    labels: columns.map(({ label }) => label),
    work: {
      kind: "write-rows",
      gridId: snapshot.grid.id,
      columns: columns.map(({ id, name }) => ({ id, name })),
      how,
      rows: chosen.map(({ row }) => ({ rowId: row.rowId, seen: row.mark })),
    },
    places: chosen.flatMap((row, target) =>
      columns.map((column) => {
        const value = written.get(target)?.[column.id];
        return {
          target,
          columnId: column.id,
          spot: cellSpot(snapshot, row, column.id),
          before: row.row.cells[column.id]?.shown ?? "",
          after: value ? shownValue(value) : null,
        };
      }),
    ),
    samples: {
      targets: samples.map(({ target }) => target),
      change: {
        action: "set-values",
        ...targetOf(snapshot),
        newOptions: [],
        items: samples.map(({ target, sample }) => {
          const { row } = chosen[target]!;
          return { rowId: row.rowId, seen: row.mark, values: sample };
        }),
      },
    },
    hidden: chosen.filter(({ row }) => row.hidden).length * columns.length,
    requests: Math.ceil(chosen.length / ROWS_PER_REQUEST),
  });
}

export function textLater({
  document,
  text,
  how,
  chosen,
  samples: given,
}: Later<LabeledBlock, string>): DraftResult {
  const samples = sampleTargets(given, chosen, "段");
  const written = new Map(samples.map(({ target, sample }) => [target, sample]));
  return onlyDraft({
    document,
    action: "set-text",
    text,
    gridId: null,
    grid: null,
    columns: [],
    labels: [],
    work: {
      kind: "write-text",
      how,
      blocks: chosen.map(({ block }) => ({ blockId: block.blockId, seen: block.mark })),
    },
    places: chosen.map(({ block }, target) => ({
      target,
      columnId: null,
      spot: block.spot,
      before: block.text,
      after: written.get(target) ?? null,
    })),
    samples: {
      targets: samples.map(({ target }) => target),
      change: {
        action: "set-text",
        items: samples.map(({ target, sample }) => {
          const { block } = chosen[target]!;
          return { blockId: block.blockId, seen: block.mark, find: null, text: sample };
        }),
      },
    },
    hidden: 0,
    requests: chosen.length,
  });
}

const onlyDraft = (
  draft: Omit<DraftResult["drafts"][number], "dangers" | "effects" | "addedAt">,
): DraftResult => ({
  drafts: [{ ...draft, dangers: [], effects: [], addedAt: null }],
  unchanged: 0,
  skipped: [],
});

/** 样例要从这一项里选，返回各是第几个；按顺序排好，不重复。 */
function sampleTargets<Sample>(
  samples: ReadonlyArray<{ label: string; sample: Sample }>,
  chosen: ReadonlyArray<{ label: string }>,
  unit: "行" | "段",
): Array<{ target: number; sample: Sample }> {
  const found = new Map(
    samples.map(({ label, sample }) => {
      const target = chosen.findIndex((place) => place.label === label);
      if (target < 0)
        throw new ToolInputError(`样例要从这一项要写的${unit}里选，${label} 不在里面。`);
      return [target, sample] as const;
    }),
  );
  return [...found]
    .map(([target, sample]) => ({ target, sample }))
    .sort((left, right) => left.target - right.target);
}
