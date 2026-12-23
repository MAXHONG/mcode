import { LIBRARY_LIMITS, type LibraryCardField } from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import { adoptDuplicates, noteDuplicate } from "./duplicateStore.js";
import {
  type DocumentCard,
  type DocumentRow,
  editedFieldsOf,
  SELECT_DOCUMENT,
  toDocument,
  writeCard,
} from "./documentRows.js";
import type { SourceFile } from "./sourceFiles.js";

export interface Registration {
  documentId: string;
  outcome: "added" | "updated" | "unchanged";
}

interface CardChanges extends Partial<DocumentCard> {
  sourceUrl?: string | null;
  starred?: boolean;
}

/** 重新排队总是收回认领：正在整理的一方提交时会发现认领已失效并丢弃结果。 */
export const REQUEUE = `status = 'queued', issue_code = NULL, issue_detail = NULL, attempts = 0,
  retry_at = NULL, claimed_by = NULL, claimed_at = NULL, progress_done = 0, progress_total = 0,
  queued_at = :now, content_revision = content_revision + 1, revision = revision + 1,
  updated_at = :now`;

const STATE_WHEN_PRESENT = `CASE WHEN read_hash IS NULL OR read_hash = content_hash
  THEN 'current' ELSE 'changed' END`;

export function getRow(db: LibraryDb, id: string): DocumentRow | null {
  const row = db.prepare(`${SELECT_DOCUMENT} WHERE d.id = ?`).get(id);
  return (row as DocumentRow | undefined) ?? null;
}

export function getRows(db: LibraryDb, ids: readonly string[]): Map<string, DocumentRow> {
  const rows = db
    .prepare(`${SELECT_DOCUMENT} WHERE d.id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ids)) as unknown as DocumentRow[];
  return new Map(rows.map((row) => [row.id, row]));
}

/** 有文件可以核对的文档；在线文档的变化由同步登记。 */
export function listFileRows(db: LibraryDb): DocumentRow[] {
  return db
    .prepare(`${SELECT_DOCUMENT} WHERE d.source_kind <> 'connector'`)
    .all() as unknown as DocumentRow[];
}

export function rowBySource(
  db: LibraryDb,
  source: Pick<SourceFile, "kind" | "key">,
): DocumentRow | null {
  const row = db
    .prepare(`${SELECT_DOCUMENT} WHERE d.source_kind = ? AND d.source_key = ?`)
    .get(source.kind, source.key);
  return (row as DocumentRow | undefined) ?? null;
}

/**
 * 内容相同的文件。不含在线文档：它没有文件路径，会被当成“原文件不在了”而改成指向新导入的文件，
 * 从此不再跟着平台更新。同一篇的在线版和导出版各记一份。
 */
export function rowsByHash(db: LibraryDb, hash: string): DocumentRow[] {
  return db
    .prepare(
      `${SELECT_DOCUMENT} WHERE d.content_hash = ? AND d.source_kind <> 'connector'
      ORDER BY d.imported_at, d.id`,
    )
    .all(hash) as unknown as DocumentRow[];
}

/**
 * 登记一份原文件。同一来源视为新版本；内容与库里另一份相同时不重复登记，避免计数重复。
 * 那一份的原文件已经不在时，说明文件改了名或换了位置，改为指向新位置。
 */
export function registerSource(
  db: LibraryDb,
  source: SourceFile,
  context: { newId: string; missingIds: ReadonlySet<string>; now: number },
): Registration {
  const { now } = context;
  const existing = rowBySource(db, source);
  if (existing) {
    if (existing.content_hash !== source.hash) {
      replaceContent(db, existing.id, source, now);
      return { documentId: foldTwin(db, existing.id), outcome: "updated" };
    }
    refreshSource(db, existing.id, source, now);
    return { documentId: existing.id, outcome: "unchanged" };
  }
  const twins = rowsByHash(db, source.hash);
  const present = twins.find((row) => !context.missingIds.has(row.id));
  if (present) {
    noteDuplicate(db, present.id, source);
    return { documentId: present.id, outcome: "unchanged" };
  }
  const moved = twins[0];
  if (moved) {
    db.prepare(
      `UPDATE documents SET source_kind = :kind, source_key = :key, file_name = :fileName,
        format = :format WHERE id = :id`,
    ).run({
      id: moved.id,
      kind: source.kind,
      key: source.key,
      fileName: source.fileName,
      format: source.format,
    });
    writeCard(db, moved.id, source.fileName, toDocument(moved));
    refreshSource(db, moved.id, source, now);
    adoptDuplicates(db, moved.id, source);
    return { documentId: moved.id, outcome: "updated" };
  }
  insertDocument(db, context.newId, source, now);
  return { documentId: context.newId, outcome: "added" };
}

/**
 * 换了内容后和另一份完全相同时只留一份，另一份改记为重复文件，避免计数重复。返回留下的那份的 id。
 * 优先去掉刚换内容的这份；它有用户的修改时去掉另一份，两份都有修改时都留下。
 * 另一份是上传的文件时也留下：它的副本由上传服务保管，这里删不掉。
 */
export function foldTwin(db: LibraryDb, id: string): string {
  const row = getRow(db, id)!;
  const twin = rowsByHash(db, row.content_hash).find(
    (other) => other.id !== id && other.source_state !== "missing",
  );
  if (!twin) return id;
  if (isUntouched(db, row)) {
    replaceByDuplicate(db, row, twin.id);
    return twin.id;
  }
  if (twin.source_kind === "local-file" && isUntouched(db, twin)) replaceByDuplicate(db, twin, id);
  return id;
}

function replaceByDuplicate(db: LibraryDb, row: DocumentRow, keptId: string): void {
  db.prepare("UPDATE duplicates SET document_id = ? WHERE document_id = ?").run(keptId, row.id);
  noteDuplicate(db, keptId, {
    kind: row.source_kind,
    key: row.source_key,
    path: row.source_kind === "local-file" ? row.source_path : null,
    fileName: row.file_name,
    sizeBytes: row.size_bytes,
    modifiedAt: row.source_modified_at,
    hash: row.content_hash,
  });
  deleteDocuments(db, [row.id]);
}

/** 用户没有收藏、没有改过卡片、没有改过或删过要点。 */
export const UNTOUCHED = `(d.starred = 0 AND d.edited_fields = '[]'
  AND NOT EXISTS (SELECT 1 FROM points e WHERE e.document_id = d.id AND e.edited = 1)
  AND NOT EXISTS (SELECT 1 FROM removed_points e WHERE e.document_id = d.id))`;

function isUntouched(db: LibraryDb, row: DocumentRow): boolean {
  const untouched = db
    .prepare(`SELECT 1 FROM documents d WHERE d.id = ? AND ${UNTOUCHED}`)
    .get(row.id);
  return untouched !== undefined;
}

function insertDocument(db: LibraryDb, id: string, source: SourceFile, now: number): void {
  db.prepare(
    `INSERT INTO documents (id, source_kind, source_key, source_path, source_modified_at, file_name,
      format, size_bytes, content_hash, queued_at, imported_at, updated_at)
    VALUES (:id, :kind, :key, :path, :modifiedAt, :fileName, :format, :sizeBytes, :hash,
      :now, :now, :now)`,
  ).run({ id, now, ...source });
  adoptDuplicates(db, id, source);
  writeCard(db, id, source.fileName, {
    title: source.fileName.replace(/\.[^.]+$/u, "").slice(0, LIBRARY_LIMITS.maxTitleChars),
    summary: "",
    docType: null,
    department: null,
    date: null,
    keywords: [],
  });
}

/**
 * 原文内容变了：旧要点保留到新要点写入为止，因此标为 changed 并重新排队。
 * notBefore 用于可能还在编辑的文件，等它不再变化再整理。
 */
export function replaceContent(
  db: LibraryDb,
  id: string,
  source: Pick<SourceFile, "path" | "sizeBytes" | "modifiedAt" | "hash">,
  now: number,
  notBefore: number | null = null,
): void {
  db.prepare(
    `UPDATE documents SET source_path = :path, size_bytes = :sizeBytes,
      source_modified_at = :modifiedAt, content_hash = :hash,
      source_state = CASE WHEN read_hash IS NULL OR read_hash = :hash THEN 'current'
        ELSE 'changed' END,
      ${REQUEUE}
    WHERE id = :id`,
  ).run({
    id,
    path: source.path,
    sizeBytes: source.sizeBytes,
    modifiedAt: source.modifiedAt,
    hash: source.hash,
    now,
  });
  db.prepare("UPDATE documents SET retry_at = ? WHERE id = ?").run(notBefore, id);
}

/** 原文件在，内容没变：更新位置和时间，之前标为找不到的恢复，因打不开而失败的重新排队。 */
export function refreshSource(
  db: LibraryDb,
  id: string,
  source: Pick<SourceFile, "path" | "sizeBytes" | "modifiedAt">,
  now: number,
): { requeued: boolean } {
  db.prepare(
    `UPDATE documents SET source_path = :path, size_bytes = :sizeBytes,
      source_modified_at = :modifiedAt, source_state = ${STATE_WHEN_PRESENT},
      revision = revision + 1, updated_at = :now
    WHERE id = :id AND (source_path IS NOT :path OR size_bytes <> :sizeBytes
      OR source_modified_at <> :modifiedAt OR source_state = 'missing')`,
  ).run({
    id,
    path: source.path,
    sizeBytes: source.sizeBytes,
    modifiedAt: source.modifiedAt,
    now,
  });
  const retried = db
    .prepare(
      `UPDATE documents SET ${REQUEUE} WHERE id = :id AND status = 'failed'
        AND issue_code IN ('file-not-found', 'file-unreadable')`,
    )
    .run({ id, now });
  return { requeued: retried.changes === 1 };
}

export function markMissing(db: LibraryDb, id: string, now: number): void {
  db.prepare(
    `UPDATE documents SET source_state = 'missing', revision = revision + 1, updated_at = :now
    WHERE id = :id AND source_state <> 'missing'`,
  ).run({ id, now });
}

/** 返回实际重新排队的文档。 */
export function requeueDocuments(db: LibraryDb, ids: readonly string[], now: number): string[] {
  const requeue = db.prepare(`UPDATE documents SET ${REQUEUE} WHERE id = :id`);
  return ids.filter((id) => requeue.run({ id, now }).changes === 1);
}

/** 移除分两步，中间要删除存放副本。先移出队列，否则队列可能又把它读一遍发给模型。 */
export function holdDocuments(db: LibraryDb, ids: readonly string[], now: number): void {
  const hold = db.prepare(
    `UPDATE documents SET status = 'failed', issue_code = 'interrupted', issue_detail = NULL,
      retry_at = NULL, claimed_by = NULL, claimed_at = NULL, revision = revision + 1,
      updated_at = :now
    WHERE id = :id`,
  );
  for (const id of ids) hold.run({ id, now });
}

/** 要点和删除记录由外键级联清理。 */
export function deleteDocuments(db: LibraryDb, ids: readonly string[]): void {
  const remove = db.prepare("DELETE FROM documents WHERE id = ?");
  for (const id of ids) remove.run(id);
}

export function touchDocument(db: LibraryDb, id: string, now: number): void {
  db.prepare("UPDATE documents SET revision = revision + 1, updated_at = ? WHERE id = ?").run(
    now,
    id,
  );
}

/** 只有值真的变了才算用户改过，否则一次表单保存就会锁住所有字段。 */
export function updateCard(
  db: LibraryDb,
  row: DocumentRow,
  changes: CardChanges,
  now: number,
): void {
  const { sourceUrl, starred, ...cardChanges } = changes;
  const current = toDocument(row);
  const edited = new Set(current.editedFields);
  const card: DocumentCard = { ...current };
  for (const field of Object.keys(cardChanges) as Array<keyof DocumentCard>) {
    if (isSameValue(field, current, cardChanges)) continue;
    Object.assign(card, { [field]: cardChanges[field] });
    edited.add(field satisfies LibraryCardField);
  }
  if (sourceUrl !== undefined && sourceUrl !== current.sourceUrl) edited.add("sourceUrl");
  writeCard(db, row.id, row.file_name, card);
  db.prepare(
    "UPDATE documents SET source_url = :sourceUrl, starred = :starred, edited_fields = :edited WHERE id = :id",
  ).run({
    id: row.id,
    sourceUrl: sourceUrl === undefined ? current.sourceUrl : sourceUrl,
    starred: (starred ?? current.starred) ? 1 : 0,
    edited: JSON.stringify([...edited]),
  });
  touchDocument(db, row.id, now);
}

function isSameValue(
  field: keyof DocumentCard,
  current: DocumentCard,
  next: Partial<DocumentCard>,
): boolean {
  if (field === "keywords") return current.keywords.join("\n") === next.keywords?.join("\n");
  if (field === "date")
    return current.date?.from === next.date?.from && current.date?.to === next.date?.to;
  return current[field] === next[field];
}

/** 整理时合并卡片：用户改过的字段以库里的当前值为准。 */
export function mergeCard(row: DocumentRow, read: DocumentCard): DocumentCard {
  const current = toDocument(row);
  const edited = new Set<LibraryCardField>(editedFieldsOf(row));
  const pick = <K extends keyof DocumentCard>(field: K): DocumentCard[K] =>
    edited.has(field) ? current[field] : read[field];
  // 在线文档的标题跟着平台走，和用户在平台上看到的一致。
  const readTitle = row.source_kind === "connector" ? current.title || read.title : pick("title");
  return {
    title: readTitle || current.title,
    summary: pick("summary"),
    docType: pick("docType"),
    department: pick("department"),
    date: pick("date"),
    keywords: pick("keywords"),
  };
}
