import { ConnectorError } from "@mcode/shared";
import { formatArea } from "../csvPage.js";
import { isInconclusive } from "../failures.js";
import { isObject, requireList } from "../shape.js";
import type { EditScope } from "./scope.js";
import { isBlankCell, rowsPerCall, type SheetRow } from "./sheetGrid.js";

/**
 * 在线表格里的图片。读格子的接口对图片格子给的是空白，不查就会把有图片的表说成读全了。只数有几处，不下载。
 * 没有查清时返回 null，不影响已经读到的内容；登录、授权的问题照样抛出。
 */

/** 每一页最多查这么多次：每一格都带着样式，返回很大，中间空着很多格的大表不能为数图片多读几分钟。 */
const MAX_CALLS = 4;
const FILES = new Set<unknown>(["image", "attachment"]);

/** 格子里的图片：只可能在看起来空着的格子里，查包住它们的那一块。 */
export async function countCellPictures(
  scope: EditScope,
  sheetId: string,
  rows: readonly SheetRow[],
): Promise<number | null> {
  const blank = rows.flatMap(({ row, cells }) =>
    cells.flatMap((cell, column) => (isBlankCell(cell) ? [{ row, column }] : [])),
  );
  if (blank.length === 0) return 0;
  const columns = blank.map(({ column }) => column);
  const bottom = blank.at(-1)!.row;
  const [left, right] = [Math.min(...columns), Math.max(...columns)];
  return optionally(scope, async () => {
    let count = 0;
    let top = blank[0]!.row;
    for (let call = 0; top <= bottom; call++) {
      if (call === MAX_CALLS) return null;
      const area = { top, bottom, left, right };
      area.bottom = Math.min(
        bottom,
        top + rowsPerCall({ ...area, left: 0, right: right - left }) - 1,
      );
      const body = await scope.read("sheet", "get_cell_infos", {
        nodeId: scope.nodeId,
        sheetId,
        range: formatArea(area),
      });
      const lines = requireList(body, "cells");
      count += lines.flatMap((line) => requireList({ line }, "line")).filter(holdsPicture).length;
      const last = requireList(body, "rowIndices").at(-1);
      if (body.hasMore !== true) top = area.bottom + 1;
      else if (typeof last === "number" && last >= top) top = last + 1;
      else throw new ConnectorError("platform-changed");
    }
    return count;
  });
}

/** 浮在格子上面的图片，不属于哪一格。 */
export async function countFloatImages(scope: EditScope, sheetId: string): Promise<number | null> {
  return optionally(scope, async () => {
    const body = await scope.read("sheet", "list_float_images", { nodeId: scope.nodeId, sheetId });
    return requireList(body, "floatImages").length;
  });
}

function holdsPicture(cell: unknown): boolean {
  const richText = isObject(cell) && isObject(cell.richText) ? cell.richText : {};
  const texts = Array.isArray(richText.texts) ? richText.texts : [];
  return texts.some((text) => isObject(text) && FILES.has(text.type));
}

async function optionally(
  scope: EditScope,
  count: () => Promise<number | null>,
): Promise<number | null> {
  try {
    return await count();
  } catch (error) {
    scope.signal.throwIfAborted();
    if (!isInconclusive(error)) throw error;
    return null;
  }
}
