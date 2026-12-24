import { ConnectorError } from "@mcode/shared";
import type {
  ConnectorDocumentCheck,
  ConnectorDocumentRef,
  ConnectorDocuments,
  ConnectorSessionContext,
} from "../connectors/driver.js";
import { ToolFailure } from "./failures.js";
import { listSource } from "./listing.js";
import { NodeReader } from "./nodeReader.js";
import { openDocument } from "./opener.js";
import { searchDocuments } from "./search.js";
import { listSources, MINE, resolveLink } from "./sources.js";
import type { CallTool } from "./toolCaller.js";
import type { CallOptions } from "./toolClient.js";

/** 用户在界面上等的请求排在前面，后台列目录和核实排在后面。 */
export function createDocuments(
  { fetch, logger }: ConnectorSessionContext,
  call: CallTool,
): ConnectorDocuments {
  const nodes = new NodeReader(call);
  return {
    ownSources: [MINE],
    listSources: (cursor, signal) => listSources(call, cursor, { priority: "interactive", signal }),
    resolveLink: (url, signal) =>
      resolveLink(call, nodes, url, { priority: "interactive", signal }),
    list: ({ remoteId }, signal) =>
      listSource({ call, nodes, logger }, remoteId, { priority: "background", signal }),
    verify: (documents, signal) =>
      verifyDocuments(nodes, documents, { priority: "background", signal }),
    open: (document, options) => openDocument({ call, nodes, fetch }, document, options),
    search: (terms, limit, signal) =>
      searchDocuments(call, terms, limit, { priority: "interactive", signal }),
  };
}

async function verifyDocuments(
  nodes: NodeReader,
  documents: readonly ConnectorDocumentRef[],
  options: CallOptions,
): Promise<ConnectorDocumentCheck[]> {
  const checks: ConnectorDocumentCheck[] = [];
  for (const { remoteId } of documents) {
    try {
      await nodes.read(remoteId, options);
      checks.push({ remoteId, state: "present" });
    } catch (error) {
      options.signal.throwIfAborted();
      const check = checkOf(remoteId, error);
      if (check) checks.push(check);
      else if (!isUndecided(error)) {
        // 掉线、限流时后面的也核实不了；已经核实的照常返回，剩下的等下一轮。
        if (checks.length === 0) throw error;
        return checks;
      }
    }
  }
  return checks;
}

function checkOf(remoteId: string, error: unknown): ConnectorDocumentCheck | null {
  if (!(error instanceof ConnectorError)) return null;
  switch (error.code) {
    case "document-removed":
      return { remoteId, state: "removed" };
    case "document-forbidden":
      return { remoteId, state: "no-access" };
    case "document-restricted":
      return { remoteId, state: "no-access", restricted: true };
    default:
      return null;
  }
}

/** 只有这一篇说不清是删了还是没有权限：不下结论，继续核实别的。 */
function isUndecided(error: unknown): boolean {
  return error instanceof ToolFailure && error.kind === "final" && error.code === "platform-failed";
}
