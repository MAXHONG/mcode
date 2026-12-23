import { useCallback, useState, useSyncExternalStore } from "react";
import { LIBRARY_LIMITS } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { readSafeLocalStorage, writeSafeLocalStorage } from "@/lib/browserEnvironment.js";
import { libraryIssueText, useLibraryErrorToast } from "./libraryErrors.js";
import { libraryImporterOf } from "./libraryImporter.js";
import {
  planLibraryImport,
  type LibraryDrop,
  type LibraryImportPlan,
} from "./libraryImportPlan.js";
import { useLibraryServices } from "./useLibraryServices.js";

const UPLOAD_NOTICE_KEY = "mcode-library-upload-notice";

const subscribeNothing = () => () => {};
const readNothing = () => null;

/** 把选中、拖入的文件和文件夹交给导入器；第一次上传前先说明文件会存到哪里。 */
export function useLibraryImport() {
  const { intl } = useMcodeIntl();
  const platform = useOptionalPlatform();
  const { library } = useLibraryServices();
  const showError = useLibraryErrorToast();
  const importer = library ? libraryImporterOf(library) : null;
  const state = useSyncExternalStore(
    importer?.subscribe ?? subscribeNothing,
    importer?.getState ?? readNothing,
    readNothing,
  );
  const [pendingUpload, setPendingUpload] = useState<LibraryImportPlan | null>(null);
  const running = state?.phase === "running";

  const importDrop = useCallback(
    (drop: LibraryDrop) => {
      if (!importer) return;
      const warn = (text: string) => toast(text, { variant: "warning" });
      if (importer.getState().phase === "running") {
        warn(intl.formatMessage({ id: "library.import.alreadyRunning" }));
        return;
      }
      if (drop.files.length > LIBRARY_LIMITS.maxFilesPerImport) {
        warn(libraryIssueText(intl, "too-many-files"));
        return;
      }
      const plan = planLibraryImport(drop, (file) => platform?.getPathForFile?.(file) ?? null);
      if (plan.unreadableFolders > 0) {
        warn(intl.formatMessage({ id: "library.import.folderUnsupported" }));
        if (plan.unreadableFolders === drop.folders.length && drop.files.length === 0) return;
      }
      if (plan.uploads.length > 0 && !readSafeLocalStorage(UPLOAD_NOTICE_KEY)) {
        setPendingUpload(plan);
        return;
      }
      void importer.start(plan);
    },
    [importer, intl, platform],
  );

  const importFolders = useCallback(async () => {
    if (!importer || !platform) return;
    try {
      const single = async () => {
        const path = await platform.selectDirectory();
        return path ? [path] : [];
      };
      const paths = await (platform.selectDirectories?.() ?? single());
      if (paths.length === 0) return;
      await importer.start({ paths, uploads: [], rejected: [], unreadableFolders: 0 });
    } catch (error) {
      showError("select-folder", error);
    }
  }, [importer, platform, showError]);

  const confirmUpload = useCallback(() => {
    if (!importer || !pendingUpload) return;
    writeSafeLocalStorage(UPLOAD_NOTICE_KEY, "1");
    setPendingUpload(null);
    void importer.start(pendingUpload);
  }, [importer, pendingUpload]);

  return {
    state,
    running,
    importDrop,
    importFolders,
    pendingUploadCount: pendingUpload?.uploads.length ?? 0,
    confirmUpload,
    cancelUpload: useCallback(() => setPendingUpload(null), []),
    cancel: useCallback(() => importer?.cancel(), [importer]),
    dismiss: useCallback(() => importer?.dismiss(), [importer]),
  };
}
