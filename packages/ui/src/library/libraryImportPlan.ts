import {
  isLegacyLibraryFile,
  LIBRARY_LIMITS,
  libraryFormatOf,
  type LibraryImportItem,
  type LibraryIssueCode,
} from "@mcode/shared";

export interface LibraryImportPlan {
  /** 能取得本机路径的文件和文件夹，交给服务直接读取，不复制。 */
  paths: string[];
  /** 取不到路径的文件，分块上传。 */
  uploads: File[];
  /** 读取前就能判断不支持的文件，不必上传。 */
  rejected: LibraryImportItem[];
  /** 取不到路径的文件夹数；浏览器只给出名字，读不到里面的文件。 */
  unreadableFolders: number;
}

export interface LibraryDrop {
  files: File[];
  folders: File[];
}

const TEXT_FORMATS: ReadonlySet<string> = new Set(["markdown", "text", "html", "csv"]);

function rejectionOf(file: File): LibraryIssueCode | null {
  if (isLegacyLibraryFile(file.name)) return "format-legacy";
  const format = libraryFormatOf(file.name);
  if (!format) return "format-unsupported";
  if (file.size === 0) return "file-empty";
  const limit = TEXT_FORMATS.has(format)
    ? LIBRARY_LIMITS.maxTextFileBytes
    : LIBRARY_LIMITS.maxFileBytes;
  return file.size > limit ? "file-too-large" : null;
}

export function planLibraryImport(
  drop: LibraryDrop,
  pathOf: (file: File) => string | null,
): LibraryImportPlan {
  const plan: LibraryImportPlan = {
    paths: [],
    uploads: [],
    rejected: [],
    unreadableFolders: 0,
  };
  for (const folder of drop.folders) {
    const path = pathOf(folder);
    if (path) plan.paths.push(path);
    else plan.unreadableFolders++;
  }
  for (const file of drop.files) {
    const code = rejectionOf(file);
    if (code) {
      plan.rejected.push({
        fileName: file.name,
        documentId: null,
        outcome: "rejected",
        issue: { code },
      });
      continue;
    }
    const path = pathOf(file);
    if (path) plan.paths.push(path);
    else plan.uploads.push(file);
  }
  return plan;
}

/** DataTransfer 在事件结束后就会清空，必须在 drop 回调里同步读完。 */
export function readLibraryDrop(transfer: DataTransfer): LibraryDrop {
  const drop: LibraryDrop = { files: [], folders: [] };
  for (const item of transfer.items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (!file) continue;
    (item.webkitGetAsEntry()?.isDirectory ? drop.folders : drop.files).push(file);
  }
  return drop;
}
