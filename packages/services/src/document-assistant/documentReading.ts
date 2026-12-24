import {
  ASSISTANT_LIMITS,
  type AssistantUnreadReason,
  ConnectorError,
  connectorErrorCode,
  type ConnectorIssueCode,
} from "@mcode/shared";
import type { ConnectorDocumentReading } from "#src/connectors/editing.js";
import type {
  DocumentComment,
  EditGap,
  EditGrid,
  EditPage,
  GridRow,
  TextBlock,
} from "#src/connectors/editingData.js";
import { readAgain } from "./abort.js";
import {
  type CommentRow,
  gridKey,
  type LabeledComment,
  type OnlineDocument,
  type OpenDocument,
  type TextSnapshot,
} from "./documentBook.js";
import { latestMark, updateDocument } from "./documentStore.js";
import { type GridSnapshot, isWholeCount, toSnapshot } from "./gridSnapshot.js";
import { aroundRows } from "./gridText.js";
import type { Latest } from "./labels.js";
import { grantToAsk, ReadingGrantNeeded } from "./readingGrant.js";
import { sizeOf, WHOLE_PART } from "./readingRecord.js";
import { clipText, quoteNames } from "./resultText.js";
import { COMMENTS } from "./stepBooking.js";
import type { TaskSession } from "./taskSession.js";
import { isDocumentIssue } from "./taskStop.js";
import { ToolInputError } from "./toolInput.js";

const UNREAD_REASONS: Partial<Record<ConnectorIssueCode, AssistantUnreadReason>> = {
  "document-restricted": "restricted",
  "document-forbidden": "no-access",
  "document-unsupported": "unsupported",
  "link-unsupported": "unsupported",
  "document-too-large": "too-large",
  "document-removed": "removed",
  "source-not-found": "removed",
  "not-found": "removed",
};

/** 打不开、读不了的一篇，界面上写哪一种原因。 */
export const unreadReasonOf = (code: ConnectorIssueCode): AssistantUnreadReason =>
  UNREAD_REASONS[code] ?? "failed";

/** 翻页途中文档变了、断开了就从头再读，最多重读两次。 */
const MAX_READS = 3;

interface Pages<T> {
  items: T[];
  unread: number;
  /** 读到底了。 */
  complete: boolean;
  gap: EditGap | null;
}

/**
 * 读在线文档。取回来多少写进任务，决定计划和结尾要不要提醒“没有读全”；交给 AI 看过多少由 ReadingRecord 记。
 */
export class DocumentReading {
  /** 因为没有授权读不了的几篇，各缺哪一项。 */
  readonly ungranted = new Map<number, string>();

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
    this.session.memory.record.load(document.number, "chars", WHOLE_PART, {
      grid: null,
      entries: blocks.flatMap(({ block }) => {
        const size = sizeOf(block.text);
        return size > 0 ? [{ key: blockKey(block), size, spot: block.spot }] : [];
      }),
      unread: pages.unread,
      problem: pages.complete ? null : "changing",
    });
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
    const { grids } = await this.noteFailure(document, () => {
      const online = readable(document);
      return readAgain(this.session.soft, () =>
        this.call(online, (reading, signal) => reading.outline(online.ref, signal)),
      );
    });
    this.session.memory.record.outline(document.number, grids);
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

  /** grid 是 grids 给出的一张。 */
  async load(document: OpenDocument, grid: EditGrid): Promise<GridSnapshot> {
    const { book, record } = this.session.memory;
    if (grid.unsupported)
      throw new ToolInputError(
        `这一个页签里放的不是普通的表格，接口读不了，也改不了，直接告诉用户：\n${quoteNames([grid.name])}`,
      );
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
    const snapshot = toSnapshot(grid, rows, pages);
    book.grids.set(key, snapshot);
    const isFull = pages.items.length === ASSISTANT_LIMITS.gridRows;
    record.load(document.number, "rows", grid.id, {
      grid: grid.name,
      entries: [
        ...aroundRows(snapshot).map(({ key }) => ({ key, size: 0, spot: null })),
        ...rows.map(({ row }) => ({
          key: rowKey(row),
          size: 1,
          spot:
            row.row === null
              ? null
              : { kind: "row" as const, grid: grid.name, row: row.row, name: "" },
        })),
      ],
      unread: pages.unread,
      problem: pages.complete ? pages.gap : isFull ? "row-limit" : "changing",
    });
    const read = [...known, snapshot];
    const unread = record.unreadIn(document.number);
    await this.note(document, {
      read: read.reduce((count, { rows }) => count + rows.length, 0),
      total: read.every(isWholeCount)
        ? read.reduce((count, { rows }) => count + rows.length, 0)
        : grid.rowCount,
      unread,
      complete: read.every(({ complete, gap }) => complete && gap === null) && unread === 0,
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
    return this.noteFailure(document, () => {
      const online = readable(document);
      return this.pages(online, limit, (reading, cursor, signal) =>
        page(reading, online.ref, cursor, signal),
      );
    });
  }

  /** 这一篇读不了时记下原因，界面写明是哪一种。只差一项授权的抛 ReadingGrantNeeded。 */
  private async noteFailure<T>(document: OpenDocument, run: () => Promise<T>): Promise<T> {
    const { number, kind, online } = document;
    const { record } = this.session.memory;
    const unit = kind === "text" ? "chars" : "rows";
    try {
      return await run();
    } catch (error) {
      const isRestricted = online?.restricted ?? false;
      if (isRestricted || isDocumentIssue(error)) {
        const reason = isRestricted ? "restricted" : unreadReasonOf(connectorErrorCode(error)!);
        record.fail(number, unit, reason);
      }
      if (online && connectorErrorCode(error) === "permission-missing") {
        const accounts = await this.session.parts.editing.accounts();
        const grant = grantToAsk(accounts, online.account, error);
        if (grant) {
          record.fail(number, unit, "not-authorized", grant);
          this.ungranted.set(number, grant);
          throw new ReadingGrantNeeded(document, grant);
        }
      }
      throw error;
    }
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
    let last: Pages<T> = { items: [], unread: 0, complete: false, gap: null };
    for (let reads = 0; reads < MAX_READS; reads += 1) {
      last = { items: [], unread: 0, complete: false, gap: null };
      const reading = last;
      try {
        await this.call(online, async (connector, signal) => {
          let cursor: string | null = null;
          do {
            const next: EditPage<T> = await page(connector, cursor, signal);
            const room = (limit ?? Number.POSITIVE_INFINITY) - reading.items.length;
            for (const item of next.items.slice(0, room)) reading.items.push(item);
            reading.unread += next.unread;
            reading.gap = next.gap ?? reading.gap;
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

export const blockKey = ({ blockId, mark }: TextBlock) => `${blockId} ${mark}`;
export const rowKey = ({ rowId, mark }: GridRow) => `${rowId} ${mark}`;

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
