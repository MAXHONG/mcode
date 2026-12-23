import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryDatabase } from "./database.js";
import type { DocumentRow } from "./documentRows.js";
import {
  foldTwin,
  getRow,
  listFileRows,
  markMissing,
  refreshSource,
  replaceContent,
} from "./documentStore.js";
import { type DuplicateRow, forgetDuplicate, localDuplicates } from "./duplicateStore.js";
import { importLocalFile } from "./importer.js";
import { canRead, hashFile, statFile } from "./sourceFiles.js";

const CHECK_INTERVAL_MS = 30_000;
const STAT_BATCH = 16;
/** 刚保存的文件稍等一下再整理；整理到一半又变了说明正在编辑，要等更久，避免反复花费模型用量。 */
const SETTLE_MS = 10_000;
const SETTLE_WHILE_EDITING_MS = 5 * 60_000;

interface SourceMonitorEvents {
  /** 原文状态有变化，界面需要重新读取。 */
  stateChanged(): void;
  /** 内容变了或重新找到，文档已回到队列。 */
  requeued(documentId: string): void;
}

/**
 * 核对原文件和登记时是否一致。先比大小和修改时间，变了才算哈希：
 * 备份、同步工具经常只改时间，不能因此重新整理。
 */
export class SourceMonitor {
  private running: Promise<void> | null = null;
  private checkedAt = 0;

  constructor(
    private readonly database: LibraryDatabase,
    private readonly events: SourceMonitorEvents,
    private readonly logger: ServiceLogger,
  ) {}

  /** 检查全部文档；同时只跑一轮，后来的调用等同一轮的结果。 */
  checkAll(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = null;
      this.checkedAt = Date.now();
    });
    return this.running;
  }

  checkInBackground(): void {
    if (this.running || Date.now() - this.checkedAt < CHECK_INTERVAL_MS) return;
    this.checkAll().catch((error: unknown) => {
      this.logger.warn(undefined, "library source check failed", {
        name: error instanceof Error ? error.name : typeof error,
      });
    });
  }

  /** 检查一份并返回最新的登记信息；文档已被移除时返回 null。在线文档不在这里联网核对。 */
  async check(documentId: string): Promise<DocumentRow | null> {
    const row = await this.database.read((db) => getRow(db, documentId));
    if (!row || row.source_kind === "connector") return row;
    await this.compare(row);
    return this.database.read((db) => getRow(db, documentId));
  }

  private async run(): Promise<void> {
    const rows = await this.database.read(listFileRows);
    for (let start = 0; start < rows.length; start += STAT_BATCH)
      await Promise.all(rows.slice(start, start + STAT_BATCH).map((row) => this.compare(row)));
    // 放在后面：所指的文档可能刚刚换了内容。
    for (const row of await this.database.read(localDuplicates)) await this.checkDuplicate(row);
  }

  private async checkDuplicate(row: DuplicateRow & { replaced: number }): Promise<void> {
    const path = row.source_path!;
    try {
      const facts = await statFile(path);
      const changed =
        row.replaced === 1 ||
        facts?.sizeBytes !== row.size_bytes ||
        facts.modifiedAt !== row.modified_at;
      if (!changed) return;
      if (!facts)
        return await this.database.write((db) =>
          forgetDuplicate(db, { kind: row.source_kind, key: row.source_key }),
        );
      const { outcome, documentId } = await importLocalFile(this.database, { path });
      if (!documentId || outcome === "unchanged") return;
      this.events.requeued(documentId);
      this.events.stateChanged();
    } catch {
      // 与原文一样，暂时读不到时保持原状，下一轮再看。
    }
  }

  private async compare(row: DocumentRow): Promise<void> {
    const path = row.source_path;
    if (!path) return;
    let facts: Awaited<ReturnType<typeof statFile>>;
    let hash = row.content_hash;
    try {
      facts = await statFile(path);
      if (facts && !isSameFile(row, facts)) hash = await hashFile(path);
    } catch {
      // 没有权限或磁盘暂时不可用时无法判断，保持原状；真正读取时会报告打不开。
      return;
    }
    const wasMissing = row.source_state === "missing";
    // 权限、占用或网络盘的问题恢复后，大小和时间都没变，也要重新整理。
    const recovered =
      facts !== null &&
      row.status === "failed" &&
      row.issue_code === "file-unreadable" &&
      (await canRead(path));
    if (!recovered && (facts ? isSameFile(row, facts) && !wasMissing : wasMissing)) return;
    const outcome = await this.database.write((db): "stale" | "updated" | "requeued" => {
      const current = getRow(db, row.id);
      // 比对期间已被重新导入或移除，以新的登记为准。
      if (!current || current.source_path !== path || current.content_hash !== row.content_hash)
        return "stale";
      const now = Date.now();
      if (!facts) {
        markMissing(db, row.id, now);
        return "updated";
      }
      if (hash === row.content_hash)
        return refreshSource(db, row.id, { path, ...facts }, now).requeued ? "requeued" : "updated";
      const settle = current.progress_total > 0 ? SETTLE_WHILE_EDITING_MS : SETTLE_MS;
      const settledAt = Math.min(facts.modifiedAt, now) + settle;
      replaceContent(db, row.id, { path, ...facts, hash }, now, settledAt > now ? settledAt : null);
      // 和另一份变得完全相同时，这一份只记为重复文件，不用再整理。
      return foldTwin(db, row.id) === row.id ? "requeued" : "updated";
    });
    if (outcome === "stale") return;
    if (outcome === "requeued") this.events.requeued(row.id);
    this.events.stateChanged();
  }
}

function isSameFile(row: DocumentRow, facts: { sizeBytes: number; modifiedAt: number }): boolean {
  return row.size_bytes === facts.sizeBytes && row.source_modified_at === facts.modifiedAt;
}
