import { randomUUID } from "node:crypto";
import { LibraryError, type LibraryIssueCode } from "@mcode/shared";
import type { LibraryParser } from "#src/library-parse/contract.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { LIBRARY_TRANSIENT_ISSUES, type LibraryModelGateway } from "./catalog.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import { untilAborted } from "./abort.js";
import type { LibraryDatabase } from "./database.js";
import type { DocumentReader } from "./documentReader.js";
import { issueOf, toLibraryError } from "./libraryFailure.js";
import { countPending, listDepartments } from "./overview.js";
import {
  claimNext,
  completeReading,
  failReading,
  keepClaim,
  MAX_READ_RETRIES,
  nextClaimAt,
  type ReadingClaim,
  releaseClaim,
} from "./readingClaims.js";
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
]);

interface ReaderQueueDependencies {
  database: LibraryDatabase;
  parser: LibraryParser;
  reader: DocumentReader;
  gateway: LibraryModelGateway;
  monitor: SourceMonitor;
  notifier: ChangeNotifier;
  logger: ServiceLogger;
}

/** 整理队列。文档状态都在库里，这里只负责唤醒、认领、心跳和暂停。 */
export class ReaderQueue {
  private readonly holder = randomUUID();
  private loop: Promise<void> | null = null;
  private current: { documentId: string; controller: AbortController } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private paused: { code: LibraryIssueCode; at: number } | null = null;
  private coolUntil = 0;
  private transientStreak = 0;
  /** 循环结束前又来了新的唤醒。resume 要解除暂停；wake 不能，否则每次刷新界面都会重试。 */
  private again: "wake" | "resume" | null = null;
  private closed = false;

  constructor(private readonly deps: ReaderQueueDependencies) {}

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
    if (this.current && documentIds.includes(this.current.documentId))
      this.current.controller.abort(new LibraryError("interrupted"));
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
      if ((await database.read(countPending)) === 0) return;
      const modelIssue = await this.checkModel();
      if (modelIssue) return this.pause(modelIssue);
      const claim = await database.write((db) => claimNext(db, this.holder, Date.now()));
      if (!claim) {
        const at = await database.read(nextClaimAt);
        if (at !== null) this.wakeAt(at);
        return;
      }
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
    this.current = { documentId, controller };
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
      const result = await this.produce(claim, controller.signal, keep);
      const committed =
        result && (await database.write((db) => completeReading(db, claim, result, Date.now())));
      logger.info(undefined, committed ? "library document read" : "library reading discarded", {
        documentId,
        points: committed?.points,
        issue: result?.issue?.code,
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
      const transient = LIBRARY_TRANSIENT_ISSUES.has(issue.code);
      await database.write((db) => failReading(db, claim, { issue, transient }, Date.now()));
      return transient ? issue.code : null;
    } finally {
      clearInterval(heartbeat);
      this.current = null;
      notifier.changed();
    }
  }

  /** 解析并整理；原文件在这期间变了时返回 null，由队列重新整理新内容。 */
  private async produce(
    claim: ReadingClaim,
    signal: AbortSignal,
    keep: (progress: { done: number; total: number }) => void,
  ) {
    const { database, monitor, parser, reader } = this.deps;
    // 网络盘卡住时，退出和取消不能等它。
    const row = await untilAborted(monitor.check(claim.documentId), signal);
    if (!row || row.content_revision !== claim.contentRevision) return null;
    if (row.source_state === "missing" || !row.source_path)
      throw new LibraryError("file-not-found");
    const parsed = await parser.parse({ filePath: row.source_path, format: row.format, signal });
    signal.throwIfAborted();
    const { rules, knownDepartments } = await database.read((db) => ({
      rules: listRules(db).map((rule) => rule.text),
      knownDepartments: listDepartments(db),
    }));
    const result = await reader.read({
      documentId: row.id,
      fileName: row.file_name,
      sourceModifiedAt: row.source_modified_at,
      parsed,
      rules,
      knownDepartments,
      // 这一版还没有整理成功过、又试完了最后一次，才接受不完整的结果；否则保留已有的要点，稍后再试。
      acceptPartial: row.read_hash !== row.content_hash && row.attempts >= MAX_READ_RETRIES,
      signal,
      onProgress: (done, total) => keep({ done, total }),
    });
    const latest = await untilAborted(monitor.check(claim.documentId), signal);
    return latest?.content_revision === claim.contentRevision ? result : null;
  }
}
