import type { RemoteSheet } from "#src/library/remote.js";

export interface TableContent {
  sheets: RemoteSheet[];
  /** 附件、图片等没读出文字的单元格有几处。 */
  unread: number;
}

/** 与资料库解析器的上限一致；再往后读出来也会被丢掉，只会白用本月次数。 */
export const MAX_ROWS = 20_000;
const MAX_CELLS = 200_000;

/** 一份文档里所有表格共用的非空单元格额度。 */
export class CellBudget {
  private left = MAX_CELLS;

  get exhausted(): boolean {
    return this.left <= 0;
  }

  spend(rows: ReadonlyArray<readonly string[]>): void {
    for (const row of rows) for (const cell of row) if (cell) this.left--;
  }
}
