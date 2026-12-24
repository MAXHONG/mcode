import { randomUUID } from "node:crypto";
import { LibraryError, type LibraryIssue, type LibraryIssueCode } from "@mcode/shared";
import type { LibraryParser } from "#src/library-parse/contract.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { admitAutomatic, nextAutomatic } from "./automaticReading.js";
import { LIBRARY_TRANSIENT_ISSUES, type LibraryModelGateway } from "./catalog.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import { untilAborted } from "./abort.js";
import type { LibraryDatabase, LibraryDb } from "./database.js";
import type { DocumentReader, ReadDocumentInput } from "./documentReader.js";
import type { DocumentRow } from "./documentRows.js";
import { getRow } from "./documentStore.js";
import { issueOf, toLibraryError } from "./libraryFailure.js";
import { countPending, listDepartments } from "./overview.js";
import {
  claimNext,
  completeReading,
  failReading,
  keepClaim,
  liveClaimEndsAt,
  MAX_READ_RETRIES,
  nextClaimAt,
  type ReadingClaim,
  releaseClaim,
} from "./readingClaims.js";
import { OpenTrouble } from "./openTrouble.js";
import type { RemoteOriginals } from "./remoteOriginals.js";
import {
  blockAccountOf,
  completeRemoteReading,
  completeUnchanged,
  failRemoteReading,
  noteReadVersion,
} from "./remoteReading.js";
import { readRemoteDocument } from "./remoteStore.js";
import { listRules } from "./settingsStore.js";
import type { SourceMonitor } from "./sourceMonitor.js";

const HEARTBEAT_MS = 30_000;
/** 暂停后隔这么久，打开资料库页面会再试一次。 */
const PAUSE_RETRY_MS = 60_000;
/** 限流或断网时，换一篇也一样会失败；整个队列歇一会儿，避免把后面每篇的重试次数都用完。 */
const COOL_DOWN_MS = 60_000;
const MIN_WAIT_MS = 1_000;
const MAX_WAIT_MS = 15 * 60_000;

/** 与具体文档无关的问题：整个队列停下并说明原因，不逐篇失败。 */
const PAUSING_ISSUES: ReadonlySet<LibraryIssueCode> = new Set([
  "model-not-selected",
  "model-unavailable",
  "model-auth",
  "model-no-balance",
]);

interface ReaderQueueDependencies {
  database: LibraryDatabase;
  parser: LibraryParser;
  reader: DocumentReader;
  gateway: LibraryModelGateway;
  monitor: SourceMonitor;
  remoteOriginals: Pick<RemoteOriginals, "openForReading" | "automaticHolds">;
  notifier: ChangeNotifier;
  logger: ServiceLogger;
}

/** 整理好、等着提交的结果。 */
interface Reading {
  issue: LibraryIssue | null;
  /** 认领已经失效时返回 null，结果不采用。 */
  commit(db: LibraryDb, now: number): { points: number } | null;
}

type ReportProgress = (progress: { done: number; total: number }) => void;

/** 整理队列。文档状态都在库里，这里只负责唤醒、认领、心跳和暂停。 */
export class ReaderQueue {
  private readonly holder = randomUUID();
  private loop: Promise<void> | null = null;
  private current: { claim: ReadingClaim; controller: AbortController } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private paused: { code: LibraryIssueCode; at: number } | null = null;
  private coolUntil = 0;
  private transientStreak = 0;
  /** 循环结束前又来了新的唤醒。resume 要解除暂停；wake 不能，否则每次刷新界面都会重试。 */
  private again: "wake" | "resume" | null = null;
  private closed = false;
  /** 本进程能打开的在线文档。别的进程登录的账号，这里没有接上时不去认领它的文档。 */
  private readonly connectors = new Set<string>();
  private readonly trouble = new OpenTrouble();

  constructor(private readonly deps: ReaderQueueDependencies) {}

  /** 不唤醒：连接器启动后会逐个账号报告状态，那时才需要。没用过资料库的用户不能因此多出一个库。 */
  attach(connector: string): void {
    this.connectors.add(connector);
  }

  /** 连接器停下时，正在读的那篇放回队列，不当作账号出了问题。 */
  detach(connector: string): void {
    this.connectors.delete(connector);
    if (this.current?.claim.connector === connector) this.cancelCurrent();
  }

  get pauseReason(): LibraryIssueCode | null {
    return this.paused?.code ?? null;
  }

  /** 可能有新文档要整理。暂停或歇着的时候不提前重试。 */
  wake(): void {
    const now = Date.now();
    if (now < this.coolUntil || (this.paused && now - this.paused.at < PAUSE_RETRY_MS)) return;
    this.start("wake");
  }

  /** 用户改了设置或要求重新整理：立即再试。 */
  resume(): void {
    this.coolUntil = 0;
    this.transientStreak = 0;
    this.start("resume");
  }

  /** 文档已移除、内容已变或要求重新整理：正在进行的这次结果不会被采用，尽早停下。 */
  cancel(documentIds: readonly string[]): void {
    if (this.current && documentIds.includes(this.current.claim.documentId)) this.cancelCurrent();
  }

  /** 用户收回了模型授权。 */
  cancelCurrent(): void {
    this.current?.controller.abort(new LibraryError("interrupted"));
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.cancelCurrent();
    await this.loop;
  }

  private start(mode: "wake" | "resume"): void {
    if (this.closed) return;
    if (this.loop) {
      if (this.again !== "resume") this.again = mode;
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.paused = null;
    this.loop = this.drain()
      .catch((error: unknown) => {
        toLibraryError(error, "read-queue", this.deps.logger);
        this.wakeAt(Date.now() + PAUSE_RETRY_MS);
      })
      .finally(() => {
        this.loop = null;
        const again = this.again;
        this.again = null;
        if (again === "resume") this.resume();
        else if (again) this.wake();
      });
  }

  private async drain(): Promise<void> {
    const { database, notifier } = this.deps;
    while (!this.closed) {
      const idle = (await database.read(countPending)) === 0;
      // 先排上再检查模型：模型用不了时，界面才有等待整理的文档和暂停的原因。
      if (idle && !(await this.admit())) return this.wakeForNext();
      const modelIssue = await this.checkModel();
      if (modelIssue) return this.pause(modelIssue);
      const claim = (await this.claim()) ?? ((await this.admit()) ? await this.claim() : null);
      if (!claim) return this.wakeForNext();
      notifier.changed();
      const problem = await this.readOne(claim);
      if (problem && PAUSING_ISSUES.has(problem)) return this.pause(problem);
      this.transientStreak = problem ? this.transientStreak + 1 : 0;
      if (problem === "model-rate-limited" || this.transientStreak > 1) {
        this.coolUntil = Date.now() + COOL_DOWN_MS;
        return this.wakeAt(this.coolUntil);
      }
    }
  }

  private claim(): Promise<ReadingClaim | null> {
    const connectors = [...this.connectors];
    return this.deps.database.write((db) => claimNext(db, this.holder, connectors, Date.now()));
  }

  private async admit(): Promise<boolean> {
    const connectors = [...this.connectors];
    if (connectors.length === 0) return false;
    const { database, remoteOriginals } = this.deps;
    const holds = await remoteOriginals.automaticHolds();
    return database.write((db) => admitAutomatic(db, connectors, holds, Date.now()));
  }

  /**
   * 现在没有可整理的：别的进程正在整理时等它的认领失效，否则等退避到期、账号恢复、编辑停下，
   * 或者新的一天。都没有时不留定时器。
   */
  private async wakeForNext(): Promise<void> {
    const connectors = [...this.connectors];
    const holds = await this.deps.remoteOriginals.automaticHolds();
    const now = Date.now();
    const at = await this.deps.database.read((db) => {
      const busyUntil = liveClaimEndsAt(db, now);
      if (busyUntil !== null) return busyUntil;
      const queued = nextClaimAt(db, connectors, now);
      const automatic = nextAutomatic(db, connectors, holds, now)?.readyAt ?? null;
      return queued === null || automatic === null
        ? (queued ?? automatic)
        : Math.min(queued, automatic);
    });
    if (at !== null) this.wakeAt(at);
  }

  /** 先确认模型可用再认领和解析，避免解析完大文件才发现不能整理。 */
  private async checkModel(): Promise<LibraryIssueCode | null> {
    try {
      await this.deps.gateway.describe("read");
      return null;
    } catch (error) {
      if (error instanceof LibraryError) return error.code;
      toLibraryError(error, "check-model", this.deps.logger);
      return "model-unavailable";
    }
  }

  private pause(code: LibraryIssueCode): void {
    this.paused = { code, at: Date.now() };
    this.deps.notifier.changed();
  }

  private wakeAt(at: number): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, at - Date.now()));
    // 定时器可能早 1 毫秒触发，再过一遍冷却判断会什么也不做，队列就此停住。
    this.timer = setTimeout(() => this.start("wake"), wait);
    this.timer.unref();
  }

  /** 整理一篇。返回值非空表示遇到的不是这篇文档自己的问题。 */
  private async readOne(claim: ReadingClaim): Promise<LibraryIssueCode | null> {
    const { database, notifier, logger } = this.deps;
    const { documentId } = claim;
    const startedAt = Date.now();
    const controller = new AbortController();
    this.current = { claim, controller };
    const keep = (progress: { done: number; total: number } | null) =>
      void database
        .write((db) => keepClaim(db, claim, progress, Date.now()))
        .then((held) => {
          if (!held) controller.abort(new LibraryError("interrupted"));
          else if (progress) notifier.progress();
        })
        // 写不进心跳时不中断整理：提交时还会再核对一次认领。
        .catch(() => undefined);
    const heartbeat = setInterval(() => keep(null), HEARTBEAT_MS);
    heartbeat.unref();
    try {
      // 关闭或取消可能发生在认领的同时。
      if (this.closed) controller.abort(new LibraryError("interrupted"));
      controller.signal.throwIfAborted();
      const reading = claim.connector
        ? await this.readOnline(claim, controller.signal, keep)
        : await this.readFile(claim, controller.signal, keep);
      const committed = reading && (await database.write((db) => reading.commit(db, Date.now())));
      logger.info(undefined, committed ? "library document read" : "library reading discarded", {
        documentId,
        points: committed?.points,
        issue: reading?.issue?.code,
        durationMs: Date.now() - startedAt,
      });
      if (!committed) await database.write((db) => releaseClaim(db, claim, Date.now()));
      return null;
    } catch (error) {
      if (controller.signal.aborted) {
        await database.write((db) => releaseClaim(db, claim, Date.now()));
        return null;
      }
      const issue = issueOf(toLibraryError(error, "read-document", logger));
      if (PAUSING_ISSUES.has(issue.code)) {
        await database.write((db) => releaseClaim(db, claim, Date.now()));
        return issue.code;
      }
      logger.warn(undefined, "library document not read", { documentId, code: issue.code });
      return await this.recordFailure(claim, issue);
    } finally {
      clearInterval(heartbeat);
      this.current = null;
      notifier.changed();
    }
  }

  /** 返回值的含义同 readOne。平台的问题在这里按文档和账号处理完了，不让整个队列歇着。 */
  private async recordFailure(
    claim: ReadingClaim,
    issue: LibraryIssue,
  ): Promise<LibraryIssueCode | null> {
    const { connector, documentId } = claim;
    const { failure, blocks } =
      connector === null ? { failure: issue, blocks: null } : this.trouble.judge(documentId, issue);
    const transient = failure !== null && LIBRARY_TRANSIENT_ISSUES.has(failure.code);
    await this.deps.database.write((db) => {
      const now = Date.now();
      const fail = connector === null ? failReading : failRemoteReading;
      if (failure) fail(db, claim, { issue: failure, transient }, now);
      else releaseClaim(db, claim, now);
      // 只是本进程的连接器停下了时，账号没有问题，别的进程照常整理。
      if (connector !== null && blocks && this.connectors.has(connector))
        blockAccountOf(db, documentId, blocks, now);
    });
    return transient && failure.code !== "open-failed" ? failure.code : null;
  }

  /** 解析并整理；原文件在这期间变了时返回 null，由队列重新整理新内容。 */
  private async readFile(
    claim: ReadingClaim,
    signal: AbortSignal,
    keep: ReportProgress,
  ): Promise<Reading | null> {
    const { monitor, parser } = this.deps;
    // 网络盘卡住时，退出和取消不能等它。
    const row = await untilAborted(monitor.check(claim.documentId), signal);
    if (!row || row.content_revision !== claim.contentRevision) return null;
    if (row.source_state === "missing" || !row.source_path)
      throw new LibraryError("file-not-found");
    const parsed = await parser.parse({ filePath: row.source_path, format: row.format, signal });
    const firstRead = row.read_hash !== row.content_hash;
    const result = await this.summarize(row, parsed, firstRead, signal, keep);
    const latest = await untilAborted(monitor.check(claim.documentId), signal);
    if (latest?.content_revision !== claim.contentRevision) return null;
    return { issue: result.issue, commit: (db, now) => completeReading(db, claim, result, now) };
  }

  /** 正文没变时不发给模型。整理期间平台上又有更新不影响提交，记的是读到的那个版本。 */
  private async readOnline(
    claim: ReadingClaim,
    signal: AbortSignal,
    keep: ReportProgress,
  ): Promise<Reading | null> {
    const { database, remoteOriginals } = this.deps;
    const before = await database.read((db) => ({
      row: getRow(db, claim.documentId),
      remote: readRemoteDocument(db, claim.documentId),
    }));
    if (!before.row || !before.remote) return null;
    const { remote } = before;
    const opened = await remoteOriginals.openForReading(before.row, signal);
    this.trouble.clear();
    signal.throwIfAborted();
    const noted = await database.write((db) =>
      noteReadVersion(db, claim, remote, opened, Date.now()),
    );
    if (!noted) return null;
    if (noted.unchanged)
      return { issue: null, commit: (db, now) => completeUnchanged(db, claim, opened, now) };
    const result = await this.summarize(noted.row, opened.parsed, noted.firstRead, signal, keep);
    return {
      issue: result.issue,
      commit: (db, now) => completeRemoteReading(db, claim, result, opened, now),
    };
  }

  private async summarize(
    row: DocumentRow,
    parsed: ReadDocumentInput["parsed"],
    firstRead: boolean,
    signal: AbortSignal,
    keep: ReportProgress,
  ) {
    signal.throwIfAborted();
    const { rules, knownDepartments } = await this.deps.database.read((db) => ({
      rules: listRules(db).map((rule) => rule.text),
      knownDepartments: listDepartments(db),
    }));
    return this.deps.reader.read({
      documentId: row.id,
      fileName: row.file_name,
      online: row.source_kind === "connector",
      sourceModifiedAt: row.source_modified_at,
      parsed,
      rules,
      knownDepartments,
      // 这一版还没有整理成功过、又试完了最后一次，才接受不完整的结果；否则保留已有的要点，稍后再试。
      acceptPartial: firstRead && row.attempts >= MAX_READ_RETRIES,
      signal,
      onProgress: (done, total) => keep({ done, total }),
    });
  }
}
