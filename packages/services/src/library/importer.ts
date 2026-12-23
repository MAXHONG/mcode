import { randomUUID } from "node:crypto";
import { LibraryError, type LibraryImportItem, type LibraryImportResult } from "@mcode/shared";
import type { LibraryDatabase } from "./database.js";
import {
  type Registration,
  registerSource,
  rowBySource,
  rowsByHash,
  type SourceFile,
} from "./documentStore.js";
import { issueOf } from "./libraryFailure.js";
import {
  displayName,
  expandPaths,
  type FoundFile,
  hashFile,
  localFileKey,
  mayExist,
  requireImportable,
  statFile,
  toFileError,
} from "./sourceFiles.js";

/** 登记前查好相同来源或相同内容的文档，以及它们的原文件还在不在。 */
export async function findRelated(
  database: LibraryDatabase,
  source: Pick<SourceFile, "kind" | "key" | "hash">,
) {
  const { existing, twins } = await database.read((db) => ({
    existing: rowBySource(db, source),
    twins: rowsByHash(db, source.hash),
  }));
  const missingIds = new Set<string>();
  for (const row of twins) if (!(await mayExist(row.source_path))) missingIds.add(row.id);
  return { existing, twins, missingIds };
}

/** 导入本机文件：只登记路径和内容哈希，不复制原文件。 */
export async function importLocalFiles(
  database: LibraryDatabase,
  paths: readonly string[],
): Promise<LibraryImportResult> {
  const items: LibraryImportItem[] = [];
  for (const file of await expandPaths(paths)) items.push(await importLocalFile(database, file));
  return { items };
}

async function importLocalFile(
  database: LibraryDatabase,
  file: FoundFile,
): Promise<LibraryImportItem> {
  const fileName = displayName(file.path);
  const source = await describeLocalFile(file, fileName).catch((error: unknown) =>
    toFileError(error),
  );
  if (source instanceof LibraryError)
    return {
      fileName,
      documentId: null,
      outcome: "rejected",
      issue: issueOf(source),
    };
  const { missingIds } = await findRelated(database, source);
  const registration = await database.write((db) =>
    registerSource(db, source, { newId: randomUUID(), missingIds, now: Date.now() }),
  );
  return toImportItem(fileName, registration);
}

async function describeLocalFile(file: FoundFile, fileName: string): Promise<SourceFile> {
  if (file.error) throw file.error;
  const facts = await statFile(file.path);
  if (!facts) throw new LibraryError("file-not-found");
  const format = requireImportable(fileName, facts.sizeBytes);
  return {
    kind: "local-file",
    key: localFileKey(file.path),
    path: file.path,
    fileName,
    format,
    ...facts,
    hash: await hashFile(file.path),
  };
}

export function toImportItem(fileName: string, registration: Registration): LibraryImportItem {
  return { fileName, ...registration, issue: null };
}
