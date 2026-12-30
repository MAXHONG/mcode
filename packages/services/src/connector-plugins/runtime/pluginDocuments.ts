import { type ConnectorDescriptor, ConnectorError, type HostToConnector } from "@mcode/shared";
import type { z } from "zod";
import type { ConnectorDocuments } from "#src/connectors/driver.js";
import type { RequestPriority } from "#src/connectors/driverKit.js";
import type { RemoteContent, RemoteOpenOptions } from "#src/library/remote.js";
import type { AccountProcess } from "./accountProcess.js";
import { discardDeliveredFile, takeDeliveredFile } from "./deliveredFile.js";
import {
  checksSchema,
  foundSchema,
  itemSchema,
  openedSchema,
  pageOf,
  sourceSchema,
} from "./documentSchemas.js";
import { connectorFailed } from "./faults.js";
import type { PluginProcess } from "./pluginProcess.js";
import { MethodMissingError } from "./wireErrors.js";

/** 只防连接器没完没了地给下一页。 */
const MAX_PAGES = 10_000;
/** 一个来源最多登记这么多篇。不设上限的话，坏掉的连接器能把资料库撑满。 */
const MAX_DOCUMENTS = 50_000;

const sourcePage = pageOf(sourceSchema, {});
const itemPage = pageOf(itemSchema, {});

export function createPluginDocuments(
  account: AccountProcess,
  { search: canSearch }: NonNullable<ConnectorDescriptor["capabilities"]["documents"]>,
): ConnectorDocuments {
  return {
    async listSources(cursor, signal) {
      const page = await account.call("documents/listSources", { cursor }, sourcePage, {
        signal,
        priority: "interactive",
      });
      return { items: page.items, nextCursor: page.nextCursor ?? null };
    },
    resolveLink: (url, signal) =>
      account.call("documents/resolveLink", { url }, sourceSchema, {
        signal,
        priority: "interactive",
      }),
    async *list({ remoteId }, signal) {
      const pages = eachPage(account, signal, "documents/list", itemPage, (cursor) => ({
        source: { remoteId },
        cursor,
      }));
      let listed = 0;
      for await (const { items } of pages) {
        listed += items.length;
        if (listed > MAX_DOCUMENTS) throw new ConnectorError("source-incomplete");
        yield items;
      }
    },
    async verify(documents, signal) {
      const refs = documents.map(({ remoteId, remoteType }) => ({ remoteId, remoteType }));
      const { items } = await account.call("documents/verify", { documents: refs }, checksSchema, {
        signal,
      });
      return items;
    },
    open: ({ remoteId, remoteType }, options) =>
      account.use(options.signal, (process) =>
        openDocument(process, { remoteId, remoteType }, options, account.timings.openMs),
      ),
    ...(canSearch
      ? {
          search: (terms: readonly string[], limit: number, signal: AbortSignal) =>
            search(account, terms, limit, signal),
        }
      : {}),
  };
}

async function search(
  account: AccountProcess,
  terms: readonly string[],
  limit: number,
  signal: AbortSignal,
): Promise<string[]> {
  try {
    const { remoteIds } = await account.call(
      "documents/search",
      { terms: [...terms], limit },
      foundSchema,
      { signal, priority: "interactive" },
    );
    return remoteIds.slice(0, limit);
  } catch (error) {
    // 声明了却没有实现，等于什么也没搜到；报成故障会让资料库以为这个账号连不上。
    if (error instanceof MethodMissingError) return [];
    throw error;
  }
}

async function openDocument(
  process: PluginProcess,
  document: { remoteId: string; remoteType: string },
  { knownVersion, purpose, signal }: RemoteOpenOptions,
  timeoutMs: number,
): Promise<RemoteContent> {
  const priority: RequestPriority = purpose === "read" ? "background" : "interactive";
  const opened = await process.request(
    "documents/open",
    { document, knownVersion, purpose },
    openedSchema,
    {
      signal,
      timeoutMs,
      priority,
      onLate(result) {
        const late = openedSchema.safeParse(result);
        if (late.success && late.data.kind === "file")
          void discardDeliveredFile(process.directory, late.data.path);
      },
    },
  );
  // 我们手里没有内容，却说没有变化。
  if (opened.kind === "not-modified" && knownVersion === null)
    throw connectorFailed("invalid-output");
  if (opened.kind !== "file") return opened;
  const { path, ...facts } = opened;
  return { ...facts, bytes: await takeDeliveredFile(process.directory, path) };
}

/** 从头翻到尾。中途任何一页失败都会抛出，正常结束就是列完整了。 */
export async function* eachPage<
  M extends "documents/list" | "messages/listConversations" | "messages/poll",
  Page extends { nextCursor?: string; complete?: true },
>(
  account: AccountProcess,
  signal: AbortSignal,
  method: M,
  schema: z.ZodType<Page>,
  params: (cursor: string | null) => Parameters<HostToConnector[M]>[0],
): AsyncGenerator<Page> {
  const release = account.hold();
  try {
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let index = 0; index < MAX_PAGES; index++) {
      const page: Page = await account.call(method, params(cursor), schema, { signal });
      yield page;
      // pageOf 已经保证：没有下一页时 complete 一定是 true。
      if (page.nextCursor === undefined) return;
      if (seen.has(page.nextCursor)) break;
      cursor = page.nextCursor;
      seen.add(cursor);
    }
    throw connectorFailed("invalid-output");
  } finally {
    release();
  }
}
