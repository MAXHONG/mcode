import type { LibrarySourceKind } from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import type { SourceFile } from "./sourceFiles.js";

/**
 * 内容和库里另一份完全相同的文件不重复收录，只记下来。那一份换了新内容，或者这个文件自己变了之后，
 * 它就不再是重复的，要补登记，否则旧内容会悄悄从资料库里消失。
 */
export interface DuplicateRow {
  source_kind: LibrarySourceKind;
  source_key: string;
  document_id: string;
  source_path: string | null;
  file_name: string;
  size_bytes: number;
  modified_at: number;
  content_hash: string;
}

export function noteDuplicate(
  db: LibraryDb,
  documentId: string,
  source: Omit<SourceFile, "path" | "format"> & { path: string | null },
): void {
  db.prepare(
    `INSERT OR REPLACE INTO duplicates (source_kind, source_key, document_id, source_path,
      file_name, size_bytes, modified_at, content_hash)
    VALUES (:kind, :key, :documentId, :path, :fileName, :sizeBytes, :modifiedAt, :hash)`,
  ).run({
    kind: source.kind,
    key: source.key,
    documentId,
    path: source.path,
    fileName: source.fileName,
    sizeBytes: source.sizeBytes,
    modifiedAt: source.modifiedAt,
    hash: source.hash,
  });
}

export function duplicatesOf(db: LibraryDb, documentId: string): DuplicateRow[] {
  return db
    .prepare("SELECT * FROM duplicates WHERE document_id = ? ORDER BY rowid")
    .all(documentId) as unknown as DuplicateRow[];
}

/** 本机文件里需要重新登记的可能对象；所指文档换了内容，或者原文件已经不在时，replaced 为 1。 */
export function localDuplicates(db: LibraryDb): Array<DuplicateRow & { replaced: number }> {
  return db
    .prepare(
      `SELECT p.*, (p.content_hash <> d.content_hash OR d.source_state = 'missing') AS replaced
      FROM duplicates p JOIN documents d ON d.id = p.document_id
      WHERE p.source_kind = 'local-file' AND p.source_path IS NOT NULL ORDER BY p.rowid`,
    )
    .all() as unknown as Array<DuplicateRow & { replaced: number }>;
}

export function forgetDuplicate(
  db: LibraryDb,
  source: { kind: LibrarySourceKind; key: string },
): void {
  db.prepare("DELETE FROM duplicates WHERE source_kind = ? AND source_key = ?").run(
    source.kind,
    source.key,
  );
}

/** 这个文件单独收录后，其他内容相同的改为指向它。 */
export function adoptDuplicates(
  db: LibraryDb,
  documentId: string,
  source: Pick<SourceFile, "kind" | "key" | "hash">,
): void {
  forgetDuplicate(db, source);
  db.prepare("UPDATE duplicates SET document_id = ? WHERE content_hash = ?").run(
    documentId,
    source.hash,
  );
}
