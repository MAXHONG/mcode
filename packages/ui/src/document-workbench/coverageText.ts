import { ASSISTANT_LIMITS, type AssistantCoverage, type AssistantReadPart } from "@mcode/shared";
import type { WorkbenchText } from "./workbenchText.js";

/** 没读的表太多时只写前面几张的名字。 */
const MAX_NAMES = 5;

type Amount = Pick<AssistantCoverage, "unit" | "read" | "total">;

/** 差的只是没查清有没有图片：文字一行不少，写成“没有读全”就自相矛盾了。 */
const isTextRead = ({ complete, reason }: AssistantReadPart) =>
  complete || reason === "pictures-unchecked";

/** 有几张工作表、读完了几张；文字文档和只有一张表的为 null。 */
function gridsOf({ unit, parts }: AssistantCoverage): { done: number; total: number } | null {
  if (unit !== "rows" || parts.length < 2) return null;
  return { done: parts.filter(isTextRead).length, total: parts.length };
}

/** 不知道一共多少时只写读了多少。 */
function amountOf({ unit, read, total }: Amount, { text, count, counted }: WorkbenchText): string {
  return total === null
    ? counted(`coverage.${unit}`, read)
    : text(`coverage.${unit}Of`, { read: count(read), total: count(total) });
}

/** 正在读这一篇时读到哪里了；还没有读到东西时为 null。 */
export function readingProgress(
  coverage: AssistantCoverage,
  workbench: WorkbenchText,
): { label: string; done: number; total: number | null } | null {
  const { text, count } = workbench;
  const { pieces, fetched, read, total } = coverage;
  const grids = gridsOf(coverage);
  // 取回来还不等于 AI 读过，两个数不写在一起。都取回来以后等的是 AI，进度条就不再显示。
  if (fetched && !pieces)
    return {
      done: fetched.done,
      total: fetched.done < fetched.total ? fetched.total : null,
      label: text("progress.fetchedGrids", {
        done: count(fetched.done),
        total: count(fetched.total),
      }),
    };
  const steps = pieces ?? grids;
  if (steps)
    return {
      ...steps,
      label: text(pieces ? "progress.readPieces" : "progress.readGrids", {
        done: count(steps.done),
        total: count(steps.total),
      }),
    };
  return read > 0 ? { label: amountOf(coverage, workbench), done: read, total } : null;
}

/** 读了多少、哪里没读到、为什么，一行说一件事。第一行是总的。 */
export function coverageLines(coverage: AssistantCoverage, workbench: WorkbenchText): string[] {
  const { counted } = workbench;
  const { unread, parts } = coverage;
  const byProgram = parts.reduce((sum, part) => sum + part.counted, 0);
  return [
    headlineOf(coverage, workbench),
    ...(unread > 0 ? [counted("coverage.unread", unread)] : []),
    ...(byProgram > 0 ? [counted("coverage.counted", byProgram)] : []),
    ...gapsOf(coverage, workbench),
  ];
}

function headlineOf(coverage: AssistantCoverage, workbench: WorkbenchText): string {
  const { text, count, counted } = workbench;
  const { unit, read, complete, parts } = coverage;
  const grids = gridsOf(coverage);
  const all = counted(`coverage.${unit}`, read);
  if (complete || (parts.length > 0 && parts.every(isTextRead)))
    return text(complete ? "coverage.complete" : "coverage.textOnly", {
      amount: grids ? text("coverage.grids", { count: count(grids.total), amount: all }) : all,
    });
  if (read === 0) return text("coverage.nothing");
  return text("coverage.partial", {
    amount: grids
      ? text("coverage.gridsOf", {
          done: count(grids.done),
          total: count(grids.total),
          amount: all,
        })
      : amountOf(coverage, workbench),
  });
}

/** 没有读完的每一处；一点没读的表，原因一样的写在一起。 */
function gapsOf(coverage: AssistantCoverage, workbench: WorkbenchText): string[] {
  const { text, count, list, spot } = workbench;
  const hasGrids = gridsOf(coverage) !== null;
  const missing = coverage.parts.filter((part) => !isTextRead(part));
  const because = (what: string | null, reason: AssistantReadPart["reason"]) => {
    if (reason === null || reason === "not-read") return what;
    const why = text(`coverage.reason.${reason}`, { limit: count(ASSISTANT_LIMITS.gridRows) });
    return what === null ? why : text("coverage.because", { what, why });
  };
  const named = (id: "coverage.missing" | "coverage.pictures", parts: AssistantReadPart[]) =>
    text(parts.length > MAX_NAMES ? `${id}More` : id, {
      grids: list(
        parts.slice(0, MAX_NAMES).map(({ grid }) => text("coverage.name", { grid: grid ?? "" })),
      ),
      count: count(parts.length),
    });
  const started = missing
    .filter(({ read }) => read > 0)
    .map((part) => {
      const until = part.until && text("coverage.until", { spot: spot(part.until) });
      // 只有一部分的，第一行已经写了读了多少。
      const what = hasGrids
        ? text(until ? "coverage.partUntil" : "coverage.part", {
            grid: part.grid ?? "",
            amount: amountOf({ ...part, unit: coverage.unit }, workbench),
            until: until ?? "",
          })
        : until;
      return because(what, part.reason);
    });
  const untouched = missing.filter(({ read }) => read === 0);
  const reasons = [...new Set(untouched.map(({ reason }) => reason))].map((reason) => {
    if (!hasGrids) return because(null, reason);
    const own = untouched.filter((part) => part.reason === reason);
    return because(named("coverage.missing", own), reason);
  });
  const unchecked = coverage.parts.filter(({ reason }) => reason === "pictures-unchecked");
  const pictures =
    unchecked.length === 0
      ? null
      : unchecked.length === coverage.parts.length
        ? text("coverage.reason.pictures-unchecked")
        : named("coverage.pictures", unchecked);
  return [...started, ...reasons, pictures].filter((line) => line !== null);
}
