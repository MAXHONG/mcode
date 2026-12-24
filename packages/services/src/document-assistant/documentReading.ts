import { ASSISTANT_LIMITS, ConnectorError, connectorErrorCode } from "@mcode/shared";
import type { ConnectorDocumentReading } from "#src/connectors/editing.js";
import type { DocumentComment, EditGrid, EditPage } from "#src/connectors/editingData.js";
import {
  type CommentRow,
  gridKey,
  type LabeledComment,
  type OnlineDocument,
  type OpenDocument,
  type TextSnapshot,
} from "./documentBook.js";
import { latestMark, updateDocument } from "./documentStore.js";
import { type GridSnapshot, toSnapshot } from "./gridSnapshot.js";
import type { Latest } from "./labels.js";
import { clipText, quoteNames } from "./resultText.js";
import { COMMENTS } from "./stepBooking.js";
import type { TaskSession } from "./taskSession.js";
import { ToolInputError } from "./toolInput.js";

/** 翻页途中文档变了、断开了就从头再读，最多重读两次。 */
const MAX_READS = 3;

interface Pages<T> {
  items: T[];
  unread: number;
  /** 读到底了。 */
  complete: boolean;
}

/** 读在线文档。读到多少由这里统计，写进任务里给用户看，不听模型说。 */
export class DocumentReading {
  constructor(private readonly session: TaskSession) {}

  async text(document: OpenDocument): Promise<TextSnapshot> {
    const { book } = this.session.memory;
    const known = book.texts.get(document.number);
    if (known) return known;
    const pages = await this.readOnline(document, null, (reading, ref, cursor, signal) =>
      reading.blocks(ref, cursor, signal),
    );
    const blocks = await this.label(document, "", (latest) =>
      book.labelBlocks(document.number, pages.items, latest),
    );
    const snapshot = { blocks, complete: pages.complete };
    book.texts.set(document.number, snapshot);
    await this.note(document, {
      read: pages.items.length,
      total: pages.complete ? pages.items.length : null,
      unread: pages.unread,
      complete: pages.complete && pages.unread === 0,
    });
    return snapshot;
  }

  /** 有哪几张表。列和选项写之前由连接器再查，这里读一次就够。 */
  async grids(document: OpenDocument): Promise<readonly EditGrid[]> {
    const online = readable(document);
    const { grids } = await this.call(online, (reading, signal) =>
      reading.outline(online.ref, signal),
    );
    return grids;
  }

  /** name 不给时只有一张表才行。 */
  async grid(document: OpenDocument, name: string | null): Promise<GridSnapshot> {
    const { book } = this.session.memory;
    const prefix = `${document.number} `;
    const remembered = [...book.grids].find(
      ([key, { grid }]) => key.startsWith(prefix) && grid.name === name,
    );
    if (remembered) return remembered[1];
    return this.load(document, pickGrid(await this.grids(document), name));
  }

  /** 计划里记的是编号；表已经被删掉时返回 null。 */
  async gridById(document: OpenDocument, gridId: string): Promise<GridSnapshot | null> {
    const known = this.session.memory.book.grids.get(gridKey(document.number, gridId));
    if (known) return known;
    const grid = (await this.grids(document)).find(({ id }) => id === gridId);
    return grid ? this.load(document, grid) : null;
  }

  private async load(document: OpenDocument, grid: EditGrid): Promise<GridSnapshot> {
    const { book } = this.session.memory;
    const prefix = `${document.number} `;
    const key = gridKey(document.number, grid.id);
    const loaded = book.grids.get(key);
    if (loaded) return loaded;
    const pages = await this.readOnline(
      document,
      ASSISTANT_LIMITS.gridRows,
      (reading, ref, cursor, signal) => reading.rows(ref, { gridId: grid.id, cursor }, signal),
    );
    const known = [...book.grids].flatMap(([other, value]) =>
      other.startsWith(prefix) ? value : [],
    );
    const rows = await this.label(document, grid.id, (latest) =>
      book.labelRows(document.number, grid.id, pages.items, latest),
    );
    const snapshot = toSnapshot(grid, rows, pages.complete);
    book.grids.set(key, snapshot);
    const read = [...known, snapshot];
    await this.note(document, {
      read: read.reduce((count, { rows }) => count + rows.length, 0),
      total: read.every(({ complete }) => complete)
        ? read.reduce((count, { rows }) => count + rows.length, 0)
        : grid.rowCount,
      unread: pages.unread,
      complete: read.every(({ complete }) => complete) && pages.unread === 0,
    });
    return snapshot;
  }

  /** rows 只用于按记录查评论的表，一行一行地查。缺评论授权时抛 permission-missing。 */
  async comments(
    document: OpenDocument,
    rows: readonly CommentRow[] | null,
  ): Promise<LabeledComment[]> {
    const found = await this.fetchComments(document, rows);
    const { book } = this.session.memory;
    const labelled = await this.label(document, COMMENTS, (latest) =>
      book.labelComments(document.number, found, latest),
    );
    const known = (book.comments.get(document.number) ?? []).filter(
      ({ comment }) => !labelled.some((entry) => entry.comment.id === comment.id),
    );
    book.comments.set(document.number, [...known, ...labelled]);
    await this.session.save((db) =>
      updateDocument(db, this.session.taskId, document.number, {
        comment_ids: JSON.stringify([...known, ...labelled].map(({ comment }) => comment.id)),
      }),
    );
    return labelled;
  }

  /** 只读，不编号也不记下来：动手之前、做完以后各看一次有没有变。 */
  async fetchComments<Row extends Pick<CommentRow, "gridId" | "rowId">>(
    document: OpenDocument,
    rows: readonly Row[] | null,
  ): Promise<Array<{ comment: DocumentComment; row: Row | null }>> {
    const online = readable(document);
    const found: Array<{ comment: DocumentComment; row: Row | null }> = [];
    for (const row of rows ?? [null]) {
      const place = row && { gridId: row.gridId, rowId: row.rowId };
      const pages = await this.pages<DocumentComment>(online, null, (reading, cursor, signal) =>
        reading.comments(online.ref, { row: place, cursor }, signal),
      );
      // 少读了几条，用户会以为都处理完了。
      if (!pages.complete) throw new ConnectorError("conflict");
      for (const comment of pages.items) found.push({ comment, row });
    }
    return found;
  }

  private label<T>(document: OpenDocument, gridId: string, run: (latest: Latest) => T): Promise<T> {
    return this.session.read((db, task) =>
      run((seen) => latestMark(db, task.id, document.number, { gridId, ...seen })),
    );
  }

  private call<T>(
    online: OnlineDocument,
    task: (reading: ConnectorDocumentReading, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    return this.session.parts.editing.read(online.account, this.session.soft, task);
  }

  private readOnline<T>(
    document: OpenDocument,
    limit: number | null,
    page: (
      reading: ConnectorDocumentReading,
      ref: OnlineDocument["ref"],
      cursor: string | null,
      signal: AbortSignal,
    ) => Promise<EditPage<T>>,
  ): Promise<Pages<T>> {
    const online = readable(document);
    return this.pages(online, limit, (reading, cursor, signal) =>
      page(reading, online.ref, cursor, signal),
    );
  }

  private async pages<T>(
    online: OnlineDocument,
    limit: number | null,
    page: (
      reading: ConnectorDocumentReading,
      cursor: string | null,
      signal: AbortSignal,
    ) => Promise<EditPage<T>>,
  ): Promise<Pages<T>> {
    let last: Pages<T> = { items: [], unread: 0, complete: false };
    for (let reads = 0; reads < MAX_READS; reads += 1) {
      last = { items: [], unread: 0, complete: false };
      const reading = last;
      try {
        await this.call(online, async (connector, signal) => {
          let cursor: string | null = null;
          do {
            const next: EditPage<T> = await page(connector, cursor, signal);
            const room = (limit ?? Number.POSITIVE_INFINITY) - reading.items.length;
            for (const item of next.items.slice(0, room)) reading.items.push(item);
            reading.unread += next.unread;
            cursor = next.nextCursor;
            if (next.items.length > room || (reading.items.length === limit && cursor !== null))
              return;
          } while (cursor !== null);
          reading.complete = true;
        });
        return reading;
      } catch (error) {
        this.session.soft.throwIfAborted();
        // interrupted 是补授权、重新登录时换了会话，再读一次就好。
        const code = connectorErrorCode(error);
        if (code !== "conflict" && code !== "interrupted") throw error;
      }
    }
    return last;
  }

  private note(
    document: OpenDocument,
    coverage: { read: number; total: number | null; unread: number; complete: boolean },
  ): Promise<void> {
    return this.session.save((db) =>
      updateDocument(db, this.session.taskId, document.number, {
        read_count: coverage.read,
        total_count: coverage.total,
        unread: coverage.unread,
        complete: Number(coverage.complete),
      }),
    );
  }
}

/** 能用连接器读的一篇；资料库里的本机文件和不允许读的在这里挡住。 */
export function readable(document: OpenDocument): OnlineDocument {
  if (!document.online) throw new ConnectorError("document-unsupported");
  if (document.online.restricted)
    throw new ToolInputError(
      `文档 ${document.number} 的所有者禁止复制和下载，不能读，也不能改。直接告诉用户。`,
    );
  return document.online;
}

function pickGrid(grids: readonly EditGrid[], name: string | null): EditGrid {
  const [first] = grids;
  if (!first) throw new ToolInputError("这份文档里没有表。");
  const wanted = name?.trim();
  const found = wanted ? grids.find((grid) => grid.name.trim() === wanted) : first;
  if (found && (wanted || grids.length === 1)) return found;
  const problem = wanted
    ? `没有“${clipText(wanted, 60)}”这张表。`
    : "这份文档有几张表，用 sheet 写明是哪一张。";
  throw new ToolInputError(`${problem}有这几张：\n${quoteNames(grids.map((grid) => grid.name))}`);
}
