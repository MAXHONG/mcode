import type { ILibraryService } from "@mcode/services";
import {
  LIBRARY_LIMITS,
  LibraryError,
  type LibraryImportItem,
  type LibraryIssueCode,
} from "@mcode/shared";
import { reportLibraryFailure } from "./libraryErrors.js";
import type { LibraryImportPlan } from "./libraryImportPlan.js";

export interface LibraryImportState {
  phase: "idle" | "running" | "done";
  /** 正在处理的文件名；由服务直接读取本机文件时为 null。 */
  currentName: string | null;
  finished: number;
  total: number;
  /** 0–1；服务读取本机文件时没有进度，为 null。 */
  progress: number | null;
  items: LibraryImportItem[];
  /** 整批没有执行的原因，例如一次选了太多文件。 */
  issue: LibraryIssueCode | null;
  /** 取消时还没有上传的文件数。 */
  skipped: number;
}

export interface LibraryImporter {
  subscribe(listener: () => void): () => void;
  getState(): LibraryImportState;
  start(plan: LibraryImportPlan): Promise<void>;
  cancel(): void;
  dismiss(): void;
}

const IDLE: LibraryImportState = {
  phase: "idle",
  currentName: null,
  finished: 0,
  total: 0,
  progress: null,
  items: [],
  issue: null,
  skipped: 0,
};

async function uploadFile(
  service: ILibraryService,
  file: File,
  signal: AbortSignal,
  onProgress: (ratio: number) => void,
): Promise<LibraryImportItem> {
  let uploadId: string | null = null;
  let offset = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = file.slice(offset, offset + LIBRARY_LIMITS.uploadChunkBytes);
      const bytes = new Uint8Array(await chunk.arrayBuffer());
      const request = { uploadId, fileName: file.name, totalBytes: file.size, offset };
      const result = await service.uploadChunk(request, bytes);
      if (result.completed) return result.completed;
      // 服务端没有前进时继续发送会一直重复同一块。
      if (result.nextOffset <= offset) throw new LibraryError("internal");
      uploadId = result.uploadId;
      offset = result.nextOffset;
      onProgress(offset / file.size);
    }
  } catch (error) {
    if (uploadId !== null) {
      // 通知服务删掉没传完的临时文件；失败时由服务自己过期清理。
      const request = { uploadId, fileName: file.name, totalBytes: file.size, offset };
      void service.uploadChunk({ ...request, cancel: true }, new Uint8Array()).catch(() => {});
    }
    throw error;
  }
}

/** 导入状态放在页面之外：上传途中切去看别的页面，回来仍能看到进度和结果。 */
function createLibraryImporter(service: ILibraryService): LibraryImporter {
  let state = IDLE;
  let controller: AbortController | null = null;
  const listeners = new Set<() => void>();
  const setState = (patch: Partial<LibraryImportState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const settle = (items: readonly LibraryImportItem[], count: number) => {
    setState({ items: [...state.items, ...items], finished: state.finished + count });
  };

  const importPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    try {
      settle((await service.importFiles(paths)).items, paths.length);
    } catch (error) {
      setState({ issue: reportLibraryFailure("import", error) });
    }
  };

  const importUploads = async (files: readonly File[], signal: AbortSignal) => {
    for (const [index, file] of files.entries()) {
      if (signal.aborted) {
        setState({ skipped: files.length - index });
        return;
      }
      setState({ currentName: file.name, progress: 0 });
      try {
        settle([await uploadFile(service, file, signal, (progress) => setState({ progress }))], 1);
      } catch (error) {
        if (signal.aborted) {
          setState({ skipped: files.length - index });
          return;
        }
        const code = reportLibraryFailure("upload", error);
        settle(
          [{ fileName: file.name, documentId: null, outcome: "rejected", issue: { code } }],
          1,
        );
      }
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    async start(plan) {
      if (state.phase === "running") return;
      const total = plan.paths.length + plan.uploads.length;
      controller = new AbortController();
      setState({ ...IDLE, phase: "running", total, items: plan.rejected });
      await importPaths(plan.paths);
      await importUploads(plan.uploads, controller.signal);
      controller = null;
      setState({ phase: "done", currentName: null, progress: null });
    },
    cancel: () => controller?.abort(),
    dismiss() {
      if (state.phase === "done") setState(IDLE);
    },
  };
}

const importersByService = new WeakMap<ILibraryService, LibraryImporter>();

export function libraryImporterOf(service: ILibraryService): LibraryImporter {
  let importer = importersByService.get(service);
  if (!importer) {
    importer = createLibraryImporter(service);
    importersByService.set(service, importer);
  }
  return importer;
}
