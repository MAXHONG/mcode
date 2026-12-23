import { LibraryError, type LibraryDocument } from "@mcode/shared";
import type { LibraryParser, ParsedDocument } from "#src/library-parse/contract.js";
import { untilAborted } from "./abort.js";
import { type DocumentRow, toDocument } from "./documentRows.js";
import type { RemoteOriginals } from "./remoteOriginals.js";
import type { SourceMonitor } from "./sourceMonitor.js";

interface PendingParse {
  promise: Promise<ParsedDocument>;
  controller: AbortController;
  waiting: number;
}

export interface OpenOriginalOptions {
  signal?: AbortSignal;
  /** 在线文档里，用户点开的和回答问题时的都先于后台整理。 */
  purpose?: "view" | "answer";
  /** 从平台取回内容的时限；逐份查找时要短一些。 */
  timeoutMs?: number;
}

/**
 * 打开原文并解析。核对一条答案会连续多次打开同一份文档，因此保留最近几份解析结果；
 * 只在内存里，本机文件的键包含大小和修改时间，原文件一变就不再命中。在线文档由 RemoteOriginals 打开。
 */
export class OriginalReader {
  private readonly pending = new Map<string, PendingParse>();

  constructor(
    private readonly parser: LibraryParser,
    private readonly monitor: SourceMonitor,
    private readonly remote: RemoteOriginals,
  ) {}

  async open(
    documentId: string,
    options: OpenOriginalOptions = {},
  ): Promise<{ document: LibraryDocument; parsed: ParsedDocument }> {
    const { signal, purpose = "view", timeoutMs } = options;
    const row = await untilAborted(this.monitor.check(documentId), signal);
    if (!row) throw new LibraryError("not-found");
    if (row.source_kind === "connector") {
      const parsed = await this.remote.open(row, { purpose, signal, timeoutMs });
      // 打开时会登记新的版本、修改时间和标题，出处要写最新的。
      const latest = await untilAborted(this.monitor.check(documentId), signal);
      if (!latest) throw new LibraryError("not-found");
      return { document: toDocument(latest), parsed };
    }
    if (row.source_state === "missing" || !row.source_path)
      throw new LibraryError("file-not-found");
    const key = `${row.id}:${row.source_modified_at}:${row.size_bytes}`;
    const cached = this.remote.cache.file(key);
    if (cached) return { document: toDocument(row), parsed: cached };
    const parsed = await this.parse(key, row, row.source_path, signal);
    this.remote.cache.keepFile(key, parsed);
    return { document: toDocument(row), parsed };
  }

  /** 同一份文档同时只解析一次；每个调用方可以单独取消，都取消时才停止解析。 */
  private async parse(
    key: string,
    row: DocumentRow,
    filePath: string,
    signal?: AbortSignal,
  ): Promise<ParsedDocument> {
    let pending = this.pending.get(key);
    if (!pending) {
      const controller = new AbortController();
      const promise = this.parser
        .parse({ filePath, format: row.format, signal: controller.signal })
        .finally(() => this.forget(key, controller));
      pending = { promise, controller, waiting: 0 };
      this.pending.set(key, pending);
    }
    pending.waiting += 1;
    try {
      return await untilAborted(pending.promise, signal);
    } finally {
      pending.waiting -= 1;
      if (pending.waiting === 0 && this.forget(key, pending.controller))
        pending.controller.abort(new LibraryError("interrupted"));
    }
  }

  /** 只移除自己那一次解析；已经结束或被新的一次取代时返回 false。 */
  private forget(key: string, controller: AbortController): boolean {
    return this.pending.get(key)?.controller === controller && this.pending.delete(key);
  }
}
