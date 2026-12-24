import { ConnectorError } from "@mcode/shared";
import type { EditScope } from "./scope.js";

/** 在线表格的修订号，任何一次修改都会让它变大。 */
export async function readRevision(scope: EditScope): Promise<number> {
  const { revision } = await scope.read("sheet", "get_sheet_revision", { nodeId: scope.nodeId });
  if (typeof revision !== "number") throw new ConnectorError("platform-changed");
  return revision;
}
