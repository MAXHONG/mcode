import {
  type ConnectorDocumentCheck,
  type ConnectorDocumentRef,
  ConnectorError,
} from "@mcode-dev/connector-sdk";
import type { WebDavClient } from "./client.js";
import { isRootReadable } from "./listing.js";
import { parentOf, type RemotePath } from "./remotePath.js";

const CONCURRENCY = 4;

/**
 * 逐篇核实没列到的文档。同一个文件夹里有几篇时只列一次文件夹。整个网盘都打不开时不能说文档
 * 被删了，直接抛错等下一轮。
 */
export async function verifyDocuments(
  client: WebDavClient,
  documents: readonly ConnectorDocumentRef[],
  signal: AbortSignal,
): Promise<ConnectorDocumentCheck[]> {
  const groups = [...Map.groupBy(documents, ({ remoteId }) => parentOf(remoteId))];
  const checks: ConnectorDocumentCheck[] = [];
  for (let from = 0; from < groups.length; from += CONCURRENCY) {
    const wave = groups.slice(from, from + CONCURRENCY);
    const results = await Promise.all(
      wave.map(([folder, members]) =>
        checkFolder(
          client,
          folder,
          members.map(({ remoteId }) => remoteId),
          signal,
        ),
      ),
    );
    checks.push(...results.flat());
  }
  const someGone = checks.some(({ state }) => state === "removed");
  if (someGone && !(await isRootReadable(client, signal)))
    throw new ConnectorError("platform-failed", { detail: "404" });
  return checks;
}

async function checkFolder(
  client: WebDavClient,
  folder: RemotePath,
  remoteIds: readonly string[],
  signal: AbortSignal,
): Promise<ConnectorDocumentCheck[]> {
  const check = (remoteId: string, state: ConnectorDocumentCheck["state"]) => ({ remoteId, state });
  try {
    const [only, ...others] = remoteIds;
    if (only !== undefined && others.length === 0) {
      await client.stat(only, signal);
      return [check(only, "present")];
    }
    const { entries, truncated } = await client.list(folder, signal);
    const present = new Set(entries.map(({ path }) => path));
    return remoteIds.flatMap((remoteId) => {
      if (present.has(remoteId)) return [check(remoteId, "present")];
      // 文件夹没给全，不能说它不在了。
      return truncated ? [] : [check(remoteId, "removed")];
    });
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    if (error.code === "document-removed") return remoteIds.map((id) => check(id, "removed"));
    if (error.code === "document-forbidden") return remoteIds.map((id) => check(id, "no-access"));
    throw error;
  }
}
