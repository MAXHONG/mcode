import { createHash } from "node:crypto";
import { LibraryError } from "@mcode/shared";
import type {
  LibraryParser,
  LibraryParseSource,
  ParsedDocument,
} from "#src/library-parse/contract.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { untilAborted } from "./abort.js";
import type { LibraryDatabase } from "./database.js";
import type { DocumentRow } from "./documentRows.js";
import { toLibraryError } from "./libraryFailure.js";
import { OpenSlots } from "./openSlots.js";
import { OriginalCache, type RemoteOriginal } from "./originalCache.js";
import {
  LIBRARY_SOURCE_BLOCKED_ISSUES,
  type RemoteAccountRef,
  type RemoteAccountState,
  type RemoteContent,
  type RemoteDocumentReader,
  type RemoteDocumentRef,
  type RemoteOpenOptions,
} from "./remote.js";
import { RemoteAvailability } from "./remoteAvailability.js";
import { countReadableByAccount, type RemotePlace } from "./remoteLookup.js";
import {
  isRemoteRefusal,
  noteRemoteOpened,
  readRemoteDocument,
  type RemoteOpenOutcome,
} from "./remoteStore.js";

/** 刚打开过的直接用；回答之后马上核对出处时，不必每条都再问一次平台。 */
const FRESH_MS = 60_000;
const MAX_OPEN_PER_CONNECTOR = 3;
/** 从开始联网到取回内容的时限，不含排队和解析。大表格要翻几十页，平台每秒只让请求几次。 */
const TIME_LIMITS: Readonly<Record<Purpose, number>> = {
  view: 90_000,
  answer: 90_000,
  read: 300_000,
};
const SEARCH_LIMIT_MS = 5_000;

type Purpose = RemoteOpenOptions["purpose"];

interface RemoteOriginalsDependencies {
  database: LibraryDatabase;
  parser: LibraryParser;
  /** 打开时发现版本、标题或权限变了。 */
  onChanged(documentId: string, requeued: boolean): void;
  logger: ServiceLogger;
  now?: () => number;
}

export interface AutomaticHold extends RemoteAccountRef {
  until: number;
}

interface OpenRequest {
  purpose: Purpose;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** 正在打开的一篇。几个调用方共用，各自可以取消或超时，都走了才停下。 */
interface OpenTask {
  documentId: string;
  ref: RemoteDocumentRef;
  controller: AbortController;
  /** 有人在等时是 view 或 answer，只有后台整理要用时是 read。 */
  purpose: Purpose;
  waiting: number;
  /** 等结果的里面有几个是后台整理。 */
  reading: number;
  /** 轮到它、开始联网的时刻。 */
  started: PromiseWithResolvers<number>;
  /** 内容已经取回，后面只剩解析。 */
  fetched: PromiseWithResolvers<void>;
}

interface OpenJob extends OpenTask {
  opened: Promise<RemoteOriginal>;
}

/**
 * 打开在线文档的原文：通过连接器注册的读取器取回内容，在解析线程里解析，只留在内存里。
 * 资料库不认识具体产品，这里也不做任何产品的特殊处理。
 */
export class RemoteOriginals {
  /** 与本机文件共用，见 OriginalReader。 */
  readonly cache = new OriginalCache();
  private readonly readers = new Map<string, RemoteDocumentReader>();
  private readonly slots = new Map<string, OpenSlots>();
  private readonly jobs = new Map<string, OpenJob>();
  private readonly availability: RemoteAvailability;
  private readonly now: () => number;

  constructor(private readonly deps: RemoteOriginalsDependencies) {
    this.now = deps.now ?? Date.now;
    this.availability = new RemoteAvailability(this.now);
  }

  /** 返回解绑函数；同一个连接器重复注册抛 conflict。 */
  bind(connector: string, reader: RemoteDocumentReader): () => void {
    if (this.readers.has(connector)) throw new LibraryError("conflict");
    this.readers.set(connector, reader);
    return () => {
      if (this.readers.get(connector) !== reader) return;
      this.readers.delete(connector);
      this.stop((account) => account.connector === connector);
    };
  }

  /** 查看或回答时打开。timeoutMs 用于一次要查很多份的场合，到时按连不上处理。 */
  async open(
    row: DocumentRow,
    options: { purpose: "view" | "answer"; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<ParsedDocument> {
    return (await this.request(row.id, options)).parsed;
  }

  /** 后台整理时打开。版本不在这里登记，由提交整理结果的一方登记。 */
  async openForReading(
    row: DocumentRow,
    signal: AbortSignal,
  ): Promise<{ parsed: ParsedDocument; version: string; modifiedAt: number; digest: string }> {
    const { parsed, version, modifiedAt, digest } = await this.request(row.id, {
      purpose: "read",
      signal,
    });
    return { parsed, version, modifiedAt, digest };
  }

  /** 退出登录时立即停下这个账号的全部请求，并丢掉内存里的内容。 */
  setAccountState(account: RemoteAccountRef, state: RemoteAccountState, retryAt?: number): void {
    this.availability.set(account, state, retryAt);
    if (state === "signed-out") this.stop(sameAccount(account));
  }

  /** 丢掉这个账号在内存里的内容。正在打开的照常交给等着的人，只是不再留下。 */
  forget(account: RemoteAccountRef): void {
    this.dropContent(sameAccount(account));
  }

  isDown(account: RemoteAccountRef, since = this.now()): boolean {
    return !this.readers.has(account.connector) || this.availability.isDown(account, since);
  }

  /** 先不要自动整理的账号。每排一篇之前都问一次连接器，用户改了上限马上生效。 */
  async automaticHolds(): Promise<AutomaticHold[]> {
    const held = await Promise.all(
      [...this.readers].map(async ([connector, reader]) =>
        ((await reader.automaticHolds?.()) ?? []).map((hold) => ({ connector, ...hold })),
      ),
    );
    return held.flat();
  }

  /** 现在连不上（或从 since 起断开过）的连接器，以及因此打不开原文的文档数。 */
  async unavailable(since?: number): Promise<{ connectors: string[]; documents: number }> {
    const accounts = await this.deps.database.read(countReadableByAccount);
    const down = accounts.filter((account) => this.isDown(account, since));
    return {
      connectors: [...new Set(down.map(({ connector }) => connector))],
      documents: down.reduce((sum, { documents }) => sum + documents, 0),
    };
  }

  /**
   * 用平台自己的搜索排出先查哪几份，返回其中搜到的，最相关的在前。只影响先后：
   * 搜不了时返回空数组，由调用方按原来的顺序查。
   */
  async search(
    places: readonly RemotePlace[],
    terms: readonly string[],
    limit: number,
    signal: AbortSignal,
  ): Promise<string[]> {
    const accounts = Map.groupBy(places, accountKey);
    const found = await Promise.all(
      [...accounts.values()].map(async (documents) => {
        const ranked = await this.searchAccount(documents[0]!, terms, limit, signal);
        const ids = new Map(documents.map((place) => [place.remoteId, place.documentId]));
        return ranked.flatMap((remoteId, rank) => {
          const documentId = ids.get(remoteId);
          return documentId ? [{ documentId, rank }] : [];
        });
      }),
    );
    // 几个账号的结果按名次交错，不让先列出的账号占满。
    const ranked = found.flat().sort((left, right) => left.rank - right.rank);
    return [...new Set(ranked.map(({ documentId }) => documentId))];
  }

  private async searchAccount(
    { connector, accountId }: RemoteAccountRef,
    terms: readonly string[],
    limit: number,
    signal: AbortSignal,
  ): Promise<string[]> {
    const account = { connector, accountId };
    const reader = this.readers.get(connector);
    if (!reader?.search || this.availability.blockedBy(account)) return [];
    const stop = AbortSignal.any([signal, AbortSignal.timeout(SEARCH_LIMIT_MS)]);
    try {
      return await untilAborted(reader.search({ accountId, terms, limit, signal: stop }), stop);
    } catch (error) {
      if (stop.aborted) return [];
      const { code } = toLibraryError(error, "search-remote", this.deps.logger);
      // 搜索接口另有自己的限流，不代表打不开文档。
      if (LIBRARY_SOURCE_BLOCKED_ISSUES.has(code) && code !== "source-rate-limited")
        this.availability.noteFailure(account, code);
      return [];
    }
  }

  private async request(documentId: string, options: OpenRequest): Promise<RemoteOriginal> {
    const { purpose, signal } = options;
    signal?.throwIfAborted();
    const remote = await this.deps.database.read((db) => readRemoteDocument(db, documentId));
    signal?.throwIfAborted();
    if (!remote) throw new LibraryError("not-found");
    const reader = this.readers.get(remote.connector);
    if (!reader) throw new LibraryError("source-disabled");
    const known = this.cache.remote(documentId);
    // 同步刚登记了别的版本时，内存里的那份已经过时。
    const isFresh = known && this.now() - known.checkedAt < FRESH_MS;
    if (isFresh && known.version === remote.version) return known;
    const ref: RemoteDocumentRef = {
      connector: remote.connector,
      accountId: remote.account_id,
      remoteId: remote.remote_id,
      remoteType: remote.remote_type,
    };
    this.assertReachable(ref, purpose);
    const job = this.jobs.get(documentId) ?? this.start(documentId, ref, reader, known, purpose);
    job.waiting += 1;
    if (purpose === "read") job.reading += 1;
    else if (job.purpose === "read") job.purpose = purpose;
    try {
      return await this.wait(job, options);
    } finally {
      job.waiting -= 1;
      if (purpose === "read") job.reading -= 1;
      if (job.waiting === 0) {
        this.forgetTask(job);
        job.controller.abort(new LibraryError("interrupted"));
      }
    }
  }

  /** 时限只算自己这一次；同一篇还有别人在等时，取回来的内容照常给他们用。 */
  private async wait(
    job: OpenJob,
    { purpose, signal, timeoutMs }: OpenRequest,
  ): Promise<RemoteOriginal> {
    const startedAt = await untilAborted(job.started.promise, signal);
    const limit = AbortSignal.timeout(timeoutMs ?? TIME_LIMITS[purpose]);
    try {
      const stop = signal ? AbortSignal.any([signal, limit]) : limit;
      await untilAborted(job.fetched.promise, stop);
    } catch (error) {
      if (!limit.aborted || error !== limit.reason) throw error;
      // 给足了时间也没读完的，多半是内容太多：真的连不上，读取器早就报告了。
      if (timeoutMs === undefined || this.availability.wasReachedAfter(job.ref, startedAt))
        throw new LibraryError("parse-timeout");
      // 只等一小会儿的分不清，但期间同一账号什么也没读到：后面的不再一份份等。
      this.availability.noteFailure(job.ref, "source-offline");
      throw new LibraryError("source-offline");
    }
    return untilAborted(job.opened, signal);
  }

  private start(
    documentId: string,
    ref: RemoteDocumentRef,
    reader: RemoteDocumentReader,
    known: RemoteOriginal | null,
    purpose: Purpose,
  ): OpenJob {
    const controller = new AbortController();
    const task: OpenTask = {
      documentId,
      ref,
      controller,
      purpose,
      waiting: 0,
      reading: 0,
      started: Promise.withResolvers(),
      fetched: Promise.withResolvers(),
    };
    // 名额一直占到解析完：排队等解析时内容还在内存里，不能同时积压很多份。
    const opened = this.slotsOf(ref.connector)
      .run(
        () => task.purpose !== "read",
        controller.signal,
        () => this.fetchAndParse(task, reader, known),
      )
      .finally(() => this.forgetTask(task));
    opened.catch((error: unknown) => {
      task.started.reject(error);
      task.fetched.reject(error);
    });
    // 调用方可能都已经走了，没有人再等这两步。
    task.started.promise.catch(() => undefined);
    task.fetched.promise.catch(() => undefined);
    const job: OpenJob = Object.assign(task, { opened });
    this.jobs.set(documentId, job);
    return job;
  }

  private async fetchAndParse(
    job: OpenTask,
    reader: RemoteDocumentReader,
    known: RemoteOriginal | null,
  ): Promise<RemoteOriginal> {
    const { documentId, ref } = job;
    // 排队期间，前面的可能已经发现连不上。
    this.assertReachable(ref, job.purpose);
    job.started.resolve(this.now());
    const content = await this.fetch(job, reader, known);
    job.fetched.resolve();
    const original = await this.parse(job, content, known);
    // 后台整理的不留下：一晚上几百篇，会把正在看、正在核对的挤出去。
    if (job.purpose !== "read" && this.jobs.get(documentId) === job)
      this.cache.keepRemote(documentId, original);
    if (job.reading === 0) {
      const { version, modifiedAt } = original;
      const title = content.title === undefined ? {} : { title: content.title };
      await this.note(documentId, { kind: "opened", version, modifiedAt, ...title });
    }
    return original;
  }

  private async fetch(
    { controller: { signal }, documentId, purpose, ref }: OpenTask,
    reader: RemoteDocumentReader,
    known: RemoteOriginal | null,
  ): Promise<RemoteContent> {
    const startedAt = this.now();
    try {
      // 没读全的（例如多维表格不许本人读某些行）版本不变也可能已经能读了，要重新取。
      const knownVersion = known && known.parsed.warnings.length === 0 ? known.version : null;
      const content = await untilAborted(
        reader.open(ref, { knownVersion, purpose, signal }),
        signal,
      );
      this.availability.noteReached(ref);
      return content;
    } catch (error) {
      signal.throwIfAborted();
      const failure = toLibraryError(error, "open-remote", this.deps.logger);
      const { code, detail } = failure;
      this.deps.logger.warn(undefined, "remote document not opened", {
        documentId,
        code,
        durationMs: this.now() - startedAt,
      });
      if (LIBRARY_SOURCE_BLOCKED_ISSUES.has(code)) this.availability.noteFailure(ref, code);
      else if (code !== "internal") this.availability.noteReached(ref);
      if (isRemoteRefusal(code)) {
        // 收回了权限的，内存里的内容也不能再用。
        this.cache.dropRemote(documentId);
        await this.note(documentId, { kind: "failed", issue: code, detail });
      }
      throw failure;
    }
  }

  private async parse(
    { controller: { signal }, ref }: OpenTask,
    content: RemoteContent,
    known: RemoteOriginal | null,
  ): Promise<RemoteOriginal> {
    const { version, modifiedAt, unreadParts } = content;
    const facts = {
      version,
      modifiedAt,
      account: { connector: ref.connector, accountId: ref.accountId },
      checkedAt: this.now(),
    };
    if (content.kind === "not-modified") {
      // 没有给出已知版本，却说没有变化：读取器有问题，手里没有内容可用。
      if (!known) throw new LibraryError("internal");
      return { ...known, ...facts };
    }
    const source = sourceOf(content);
    // 要在交给解析线程之前算，之后内容就不在这边了。
    const digest = digestOf(source, unreadParts);
    const parsed = await this.deps.parser.parse({ ...source, unreadParts, signal });
    return { ...facts, digest, parsed };
  }

  /** 登记失败不影响已经读到的内容，下次同步还会更新。 */
  private async note(documentId: string, outcome: RemoteOpenOutcome): Promise<void> {
    try {
      const { changed, requeued } = await this.deps.database.write((db) =>
        noteRemoteOpened(db, documentId, outcome, this.now()),
      );
      if (changed) this.deps.onChanged(documentId, requeued);
    } catch (error) {
      toLibraryError(error, "note-remote-opened", this.deps.logger);
    }
  }

  /** 用户点开的只有一篇，网络可能刚恢复，照常去试；没有登录、连接器停用时试了也没用。 */
  private assertReachable(account: RemoteAccountRef, purpose: Purpose): void {
    const issue = this.availability.blockedBy(account);
    const pointless = issue === "source-signed-out" || issue === "source-disabled";
    if (issue && (purpose !== "view" || pointless)) throw new LibraryError(issue);
  }

  private slotsOf(connector: string): OpenSlots {
    const slots = this.slots.get(connector) ?? new OpenSlots(MAX_OPEN_PER_CONNECTOR);
    this.slots.set(connector, slots);
    return slots;
  }

  /** 只移除自己那一次，不能动后来新开始的一次。 */
  private forgetTask(task: OpenTask): void {
    if (this.jobs.get(task.documentId) === task) this.jobs.delete(task.documentId);
  }

  private stop(matches: (account: RemoteAccountRef) => boolean): void {
    for (const job of this.dropContent(matches))
      job.controller.abort(new LibraryError("source-signed-out"));
  }

  /** 返回正在打开的那几篇；移出登记之后，读到的内容不会再进缓存。 */
  private dropContent(matches: (account: RemoteAccountRef) => boolean): OpenJob[] {
    this.cache.dropAccounts(matches);
    const open = [...this.jobs.values()].filter((job) => matches(job.ref));
    for (const job of open) this.forgetTask(job);
    return open;
  }
}

const accountKey = ({ connector, accountId }: RemoteAccountRef) => `${connector}\n${accountId}`;

function sameAccount(account: RemoteAccountRef): (other: RemoteAccountRef) => boolean {
  return (other) => accountKey(other) === accountKey(account);
}

function sourceOf(content: Exclude<RemoteContent, { kind: "not-modified" }>): LibraryParseSource {
  switch (content.kind) {
    case "text":
      return { bytes: new TextEncoder().encode(content.text), format: content.format };
    case "sheets":
      return { sheets: content.sheets };
    case "file":
      return { bytes: content.bytes, format: content.format };
  }
}

/** 读不出的部分多了或少了也算有变化：那可能是新加的图片或附件。 */
function digestOf(source: LibraryParseSource, unreadParts = 0): string {
  const hash = createHash("sha256");
  if ("bytes" in source) hash.update(source.bytes);
  else if ("sheets" in source)
    for (const { rows, ...sheet } of source.sheets) {
      hash.update(JSON.stringify(sheet));
      for (const row of rows) hash.update(JSON.stringify(row));
    }
  return `${hash.digest("hex")}:${unreadParts}`;
}
