import { createHash } from "node:crypto";
import {
  type ConnectorContext,
  type ConnectorDocumentItem,
  ConnectorError,
} from "@mcode-dev/connector-sdk";
import type { FolderListing, WebDavClient } from "./client.js";
import { isIgnored } from "./formats.js";
import { toItem } from "./items.js";
import { ListingJournal } from "./journal.js";
import { isFolder, nameOf, type RemotePath, ROOT } from "./remotePath.js";

/** 同时列几个文件夹。 */
const CONCURRENCY = 4;
const MAX_DEPTH = 40;
const MAX_FOLDERS = 10_000;
const MAX_DOCUMENTS = 50_000;
/** 个别文件夹打不开时先列其他的；坏的多到这个数，就是整个服务器有问题。 */
const MAX_FAILED_FOLDERS = 10;

/** 换一个文件夹也一样，不接着列。 */
const EVERYWHERE: ReadonlySet<string> = new Set([
  "rate-limited",
  "offline",
  "signed-out",
  "interrupted",
]);
/** 这些情况过一会儿能接着列；其他失败从头再来。 */
const RESUMABLE: ReadonlySet<string> = new Set(["rate-limited", "offline", "platform-failed"]);

interface PendingFolder {
  path: RemotePath;
  /** 从来源到它的上一层，每一层内容的指纹。 */
  ancestors: readonly string[];
}

/** 一个文件夹列到了、去不了（被删或没有权限），或者出错了。 */
type Outcome = FolderListing | "unreachable" | ConnectorError;

/**
 * 从头到尾列一遍来源。有任何一处没列到都不能正常结束：列得到的先登记，最后抛错说明没有列完，
 * 否则 Mcode 会把没见到的文档当成已经删除。
 */
export async function* listDocuments(
  client: WebDavClient,
  { directory, logger }: Pick<ConnectorContext, "directory" | "logger">,
  source: RemotePath,
  signal: AbortSignal,
): AsyncGenerator<ConnectorDocumentItem[], void, undefined> {
  if (!isFolder(source)) {
    yield await singleDocument(client, source, signal);
    return;
  }
  const journal = await ListingJournal.open(directory, source);
  const pending: PendingFolder[] = [{ path: source, ancestors: [] }];
  const failures: ConnectorError[] = [];
  /** 因为什么、有几个文件夹没列全。 */
  const missed = { cutByServer: 0, loops: 0, tooDeep: 0, tooMany: 0 };
  let folders = 0;
  let documents = 0;
  try {
    while (pending.length > 0) {
      const wave = pending.splice(-CONCURRENCY);
      const outcomes = await readFolders(client, journal, wave, source, signal);
      for (const [index, folder] of wave.entries()) {
        const outcome = outcomes[index] ?? "unreachable";
        // 去不了的跳过：里面原来的文档随后会逐篇核实。
        if (outcome === "unreachable") continue;
        if (outcome instanceof ConnectorError) {
          failures.push(outcome);
          if (EVERYWHERE.has(outcome.code) || failures.length >= MAX_FAILED_FOLDERS) throw outcome;
          continue;
        }
        const fingerprint = fingerprintOf(outcome);
        // 和上面某一层一模一样，多半是指回上级的链接。不能确定，所以也算没列全。
        if (isLoop(outcome, fingerprint, folder.ancestors)) {
          missed.loops++;
          continue;
        }
        if (outcome.truncated) missed.cutByServer++;
        const items = outcome.entries
          .filter((entry) => !entry.folder)
          .flatMap((entry) => toItem(client.server, entry, source) ?? []);
        documents += items.length;
        folders++;
        yield items;
        const ancestors = [...folder.ancestors, fingerprint];
        const depth = depthOf(folder.path) - depthOf(source) + 1;
        for (const child of outcome.entries) {
          if (!child.folder || isIgnored(nameOf(child.path))) continue;
          if (depth > MAX_DEPTH) missed.tooDeep++;
          else if (folders + pending.length >= MAX_FOLDERS) missed.tooMany++;
          else pending.push({ path: child.path, ancestors });
        }
        if (documents > MAX_DOCUMENTS) missed.tooMany += pending.splice(0).length;
      }
    }
    if (failures[0]) throw failures[0];
  } catch (error) {
    if (error instanceof ConnectorError && RESUMABLE.has(error.code)) await journal.save();
    throw error;
  }
  await journal.clear();
  if (Object.values(missed).every((count) => count === 0)) return;
  logger.warn("listing-incomplete", { folders, documents, ...missed });
  throw new ConnectorError("source-incomplete");
}

async function singleDocument(
  client: WebDavClient,
  path: RemotePath,
  signal: AbortSignal,
): Promise<ConnectorDocumentItem[]> {
  const facts = await client.stat(path, signal).catch((error: unknown) => {
    throw asSourceFailure(error);
  });
  const item = facts.folder ? null : toItem(client.server, { ...facts, path }, path);
  return item ? [item] : [];
}

/** 一起列几个文件夹。来源自己列不了时直接抛错。 */
async function readFolders(
  client: WebDavClient,
  journal: ListingJournal,
  wave: readonly PendingFolder[],
  source: RemotePath,
  signal: AbortSignal,
): Promise<Outcome[]> {
  const results = await Promise.allSettled(
    wave.map(async ({ path }) => {
      const known = journal.get(path);
      if (known) return known;
      const listing = await client.list(path, signal);
      journal.add(path, listing);
      return listing;
    }),
  );
  signal.throwIfAborted();
  const outcomes: Outcome[] = [];
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") {
      outcomes.push(result.value);
      continue;
    }
    const error: unknown = result.reason;
    if (wave[index]?.path === source) {
      await assertRootReadable(client, source, error, signal);
      throw asSourceFailure(error);
    }
    if (!(error instanceof ConnectorError)) throw error;
    outcomes.push(isUnreachable(error) ? "unreachable" : error);
  }
  return outcomes;
}

/** 整个网盘都说找不到时，是服务器出了问题，不是这个文件夹被删了。 */
export async function assertRootReadable(
  client: WebDavClient,
  path: RemotePath,
  error: unknown,
  signal: AbortSignal,
): Promise<void> {
  if (!(error instanceof ConnectorError) || error.code !== "document-removed") return;
  const alive = path !== ROOT && (await isRootReadable(client, signal));
  if (!alive) throw new ConnectorError("platform-failed", { detail: "404" });
}

export async function isRootReadable(client: WebDavClient, signal: AbortSignal): Promise<boolean> {
  try {
    return (await client.stat(ROOT, signal)).folder;
  } catch (error) {
    if (isUnreachable(error)) return false;
    throw error;
  }
}

function isUnreachable(error: unknown): boolean {
  return (
    error instanceof ConnectorError &&
    (error.code === "document-removed" || error.code === "document-forbidden")
  );
}

function asSourceFailure(error: unknown): unknown {
  return error instanceof ConnectorError && error.code === "document-removed"
    ? new ConnectorError("source-not-found")
    : error;
}

function depthOf(folder: RemotePath): number {
  return folder.split("/").length;
}

/**
 * 有的服务器会跟着符号链接走，指回上级的链接能无限展开。带文件或 etag 的文件夹，和上面任何一层
 * 一模一样就停；只有文件夹、又没有 etag 的，同名的空文件夹套几层并不少见，重复三次才停。
 */
function isLoop(
  { entries }: FolderListing,
  fingerprint: string,
  ancestors: readonly string[],
): boolean {
  if (!entries.some((entry) => entry.folder)) return false;
  const distinctive = entries.some((entry) => !entry.folder || entry.etag);
  const repeats = ancestors.filter((ancestor) => ancestor === fingerprint).length;
  return repeats >= (distinctive ? 1 : 3);
}

function fingerprintOf({ entries }: FolderListing): string {
  const lines = entries
    .map(({ path, folder, etag, modifiedAt, sizeBytes }) =>
      JSON.stringify([nameOf(path), folder, etag, modifiedAt, sizeBytes]),
    )
    .sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}
