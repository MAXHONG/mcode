import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryOriginalSearchResult } from "./catalog.js";
import type { LibraryDatabase } from "./database.js";
import { rankForOriginals } from "./documentSearch.js";
import type { ScopeQuery } from "./inputSchemas.js";
import { toLibraryError } from "./libraryFailure.js";
import type { OriginalReader } from "./originalReader.js";
import { searchParsed } from "./originalSearch.js";
import { LIBRARY_SOURCE_BLOCKED_ISSUES } from "./remote.js";
import { findRemotePlaces, type RemotePlace } from "./remoteLookup.js";
import type { RemoteOriginals } from "./remoteOriginals.js";
import { normalizeTerms } from "./searchText.js";

const SCAN_BUDGET_MS = 20_000;
const MAX_FILES = 25;
/** 在线文档每份都要联网，查得少一些，几份同时查。 */
const MAX_ONLINE = 8;
const ONLINE_CONCURRENCY = 3;
/** 加上平台搜索的时间仍在总时限以内，才能分清是连不上还是没查完。 */
const ONLINE_OPEN_LIMIT_MS = 12_000;
/** 向平台要的结果比要查的多一些：其中有的不在资料库里，或不符合筛选条件。 */
const PLATFORM_RESULTS = 30;
/** 一份文档最多占用几分之一的命中名额，避免第一份就用完；只查一两份时相应放宽。 */
const SHARING_DOCUMENTS = 4;

interface OriginalScanDependencies {
  database: LibraryDatabase;
  originals: OriginalReader;
  remote: RemoteOriginals;
  logger: ServiceLogger;
}

/** 重新打开原文逐份查找。本机文件和在线文档各有各的数量上限，同时进行，共用一个总时限。 */
export async function scanOriginals(
  { database, originals, remote, logger }: OriginalScanDependencies,
  query: ScopeQuery & {
    terms: readonly string[];
    platformTerms?: readonly string[];
    limit: number;
  },
  signal: AbortSignal | undefined,
): Promise<LibraryOriginalSearchResult> {
  const terms = normalizeTerms(query.terms);
  const { ids, places } = await database.read((db) => {
    const ranked = rankForOriginals(db, query, terms);
    const found = findRemotePlaces(db, ranked);
    return { ids: ranked, places: new Map(found.map((place) => [place.documentId, place])) };
  });
  const budget = AbortSignal.timeout(SCAN_BUDGET_MS);
  const stop = signal ? AbortSignal.any([signal, budget]) : budget;
  const perDocument = Math.ceil(query.limit / Math.min(SHARING_DOCUMENTS, ids.length || 1));
  const results = new Map<string, ReturnType<typeof searchParsed> & { incomplete: boolean }>();
  const unreadable = new Set<string>();
  const offline = new Set<string>();

  const scanOne = async (documentId: string, timeoutMs?: number): Promise<number> => {
    try {
      const options = { signal: stop, purpose: "answer", timeoutMs } as const;
      const { parsed } = await originals.open(documentId, options);
      const found = searchParsed(parsed, terms, perDocument);
      results.set(documentId, { ...found, incomplete: parsed.warnings.length > 0 });
      return found.hits.length;
    } catch (error) {
      signal?.throwIfAborted();
      // 时间用完时没查完的这一份计入 remaining，不算打不开。
      if (budget.aborted) return 0;
      const { code } = toLibraryError(error, "search-originals", logger);
      (LIBRARY_SOURCE_BLOCKED_ISSUES.has(code) ? offline : unreadable).add(documentId);
      return 0;
    }
  };
  /** 命中够了就不再往下查。 */
  const scanAll = async (wanted: readonly string[], concurrency: number, timeoutMs?: number) => {
    const rest = [...wanted];
    let hits = 0;
    const worker = async () => {
      while (hits < query.limit && !budget.aborted) {
        const next = rest.shift();
        if (!next) return;
        hits += await scanOne(next, timeoutMs);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  };

  const online: RemotePlace[] = [];
  for (const id of ids) {
    const place = places.get(id);
    if (!place) continue;
    if (place.state === "no-access" || place.state === "missing") unreadable.add(id);
    else online.push(place);
  }
  const scanOnline = async (): Promise<string[]> => {
    const ordered = online.map(({ documentId }) => documentId);
    // 查得完时不必问平台：那会把检索词发出去。
    if (online.length <= MAX_ONLINE) {
      await scanAll(ordered, ONLINE_CONCURRENCY, ONLINE_OPEN_LIMIT_MS);
      return ordered;
    }
    const sent = query.platformTerms ?? query.terms;
    const wanted = [...new Set(sent.map((term) => term.trim()).filter(Boolean))];
    const found = wanted.length ? await remote.search(online, wanted, PLATFORM_RESULTS, stop) : [];
    const promoted = [...new Set([...found, ...ordered])];
    await scanAll(promoted.slice(0, MAX_ONLINE), ONLINE_CONCURRENCY, ONLINE_OPEN_LIMIT_MS);
    return promoted;
  };
  const files = ids.filter((id) => !places.has(id));
  const [onlineOrder] = await Promise.all([scanOnline(), scanAll(files.slice(0, MAX_FILES), 1)]);

  // 连不上的平台上，没轮到的也一样打不开；说成“没查完”会让人以为缩小范围就能查到。
  for (const place of online)
    if (!results.has(place.documentId) && !unreadable.has(place.documentId) && remote.isDown(place))
      offline.add(place.documentId);
  // 在线文档之间按新的先后排，和本机文件之间的位置不变。
  const onlineIds = new Set(onlineOrder);
  const nextOnline = onlineOrder.values();
  const order = ids.map((id) => (onlineIds.has(id) ? nextOnline.next().value! : id));
  const scanned = order.flatMap((documentId) => {
    const result = results.get(documentId);
    return result ? [{ documentId, ...result }] : [];
  });
  return {
    hits: scanned
      .flatMap(({ documentId, hits }) => hits.map((hit) => ({ documentId, ...hit })))
      .slice(0, query.limit),
    scanned: scanned.map(({ documentId, total, incomplete }) => ({
      documentId,
      total,
      incomplete,
    })),
    unreadableIds: ids.filter((id) => unreadable.has(id)),
    offlineIds: ids.filter((id) => offline.has(id)),
    remaining: ids.length - results.size - unreadable.size - offline.size,
  };
}
