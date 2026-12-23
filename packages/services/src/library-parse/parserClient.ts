import { Worker } from "node:worker_threads";
import { LibraryError } from "@mcode/shared";
import type {
  LibraryParseInput,
  LibraryParser,
  LibraryParserOptions,
  ParsedDocument,
} from "./contract.js";
import type { ParseReply, ParseRequest } from "./protocol.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MEMORY_MB = 1_024;
/** 连续导入时复用线程；空闲后释放，解析库和字体缓存占用几十 MB。 */
const IDLE_RELEASE_MS = 60_000;

interface Job {
  request: ParseRequest;
  signal: AbortSignal | undefined;
  onAbort: () => void;
  resolve(document: ParsedDocument): void;
  reject(reason: unknown): void;
}

class WorkerLibraryParser implements LibraryParser {
  readonly #options: LibraryParserOptions;
  readonly #queue: Job[] = [];
  #active: Job | null = null;
  #worker: Worker | null = null;
  #timer: NodeJS.Timeout | null = null;
  #lastId = 0;
  #disposed = false;

  constructor(options: LibraryParserOptions) {
    this.#options = options;
  }

  parse({ signal, unreadParts = 0, ...source }: LibraryParseInput): Promise<ParsedDocument> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      if (this.#disposed) {
        reject(new LibraryError("interrupted"));
        return;
      }
      const job: Job = {
        request: { id: ++this.#lastId, source, unreadParts },
        signal,
        onAbort: () => this.#cancel(job, signal!.reason),
        resolve,
        reject,
      };
      signal?.addEventListener("abort", job.onAbort, { once: true });
      this.#queue.push(job);
      this.#runNext();
    });
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    const pending = [this.#active, ...this.#queue.splice(0)];
    this.#active = null;
    for (const job of pending) {
      if (!job) continue;
      job.signal?.removeEventListener("abort", job.onAbort);
      job.reject(new LibraryError("interrupted"));
    }
    await this.#stopWorker();
  }

  #runNext(): void {
    if (this.#active || this.#disposed) return;
    const job = this.#queue.shift();
    if (!job) {
      this.#setTimer(IDLE_RELEASE_MS, () => void this.#stopWorker());
      return;
    }
    this.#active = job;
    this.#setTimer(this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS, () =>
      this.#abandon(new LibraryError("parse-timeout")),
    );
    this.#worker ??= this.#startWorker();
    try {
      const { request, transfer } = withoutCopy(job.request);
      this.#worker.postMessage(request, transfer);
    } catch {
      // 送不进线程（例如内容已经转移给别人）时只放弃这一份，不能让后面的一直排队。
      this.#abandon(new LibraryError("internal"));
    }
  }

  #startWorker(): Worker {
    const worker = new Worker(this.#options.workerUrl, {
      name: "library-parse",
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: this.#options.maxMemoryMb ?? DEFAULT_MEMORY_MB },
    });
    // 解析库可能把文档片段打印到控制台，不能混进 Host 的日志。用 destroy 而不是 resume 丢弃：
    // 读取输出会让端口保持活动，空闲的线程就会阻止进程退出。
    worker.stdout.destroy();
    worker.stderr.destroy();
    // 已被替换的线程可能还会发出退出事件，不能影响新线程上的任务。
    const isCurrent = () => this.#worker === worker;
    worker.on("message", (reply: ParseReply) => {
      if (isCurrent() && reply.id === this.#active?.request.id) this.#settle(reply);
    });
    worker.on("error", (error: NodeJS.ErrnoException) => {
      if (!isCurrent()) return;
      const outOfMemory = error.code === "ERR_WORKER_OUT_OF_MEMORY";
      this.#abandon(new LibraryError(outOfMemory ? "file-too-large" : "internal"));
    });
    worker.on("exit", () => {
      if (isCurrent()) this.#abandon(new LibraryError("internal"));
    });
    // 必须在注册监听之后：添加 message 监听会让线程重新阻止进程退出。
    worker.unref();
    return worker;
  }

  /** 解析过程无法从外部打断，取消、超时和崩溃都直接换一个新线程。 */
  #abandon(reason: unknown): void {
    void this.#stopWorker();
    this.#finish((job) => job.reject(reason));
  }

  #settle(reply: ParseReply): void {
    this.#finish((job) => {
      if ("document" in reply) job.resolve(reply.document);
      else job.reject(new LibraryError(reply.code, reply.detail));
    });
  }

  #cancel(job: Job, reason: unknown): void {
    if (this.#active === job) {
      this.#abandon(reason);
      return;
    }
    const index = this.#queue.indexOf(job);
    if (index < 0) return;
    this.#queue.splice(index, 1);
    job.reject(reason);
  }

  #finish(report: (job: Job) => void): void {
    const job = this.#active;
    this.#active = null;
    if (job) {
      job.signal?.removeEventListener("abort", job.onAbort);
      report(job);
    }
    this.#runNext();
  }

  async #stopWorker(): Promise<void> {
    this.#clearTimer();
    const worker = this.#worker;
    this.#worker = null;
    await worker?.terminate();
  }

  #setTimer(delayMs: number, run: () => void): void {
    this.#clearTimer();
    this.#timer = setTimeout(run, delayMs);
    this.#timer.unref();
  }

  #clearTimer(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}

/**
 * 大文件转移给线程，不再复制一份。只占用一部分内存块的（例如 Buffer 池里的小块）不能转移，
 * 否则会连带收走同一块里别人的数据，先复制出来。
 */
function withoutCopy(request: ParseRequest): { request: ParseRequest; transfer: ArrayBuffer[] } {
  const { source } = request;
  if (!("bytes" in source)) return { request, transfer: [] };
  const { buffer, byteLength } = source.bytes;
  if (buffer instanceof ArrayBuffer && buffer.byteLength === byteLength)
    return { request, transfer: [buffer] };
  const bytes = new Uint8Array(source.bytes);
  return { request: { ...request, source: { ...source, bytes } }, transfer: [bytes.buffer] };
}

/** 创建解析器；线程在第一次解析时才启动。 */
export function createLibraryParser(options: LibraryParserOptions): LibraryParser {
  return new WorkerLibraryParser(options);
}
