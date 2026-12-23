import { useEffect, useState, type ComponentProps, type DragEvent, type ReactNode } from "react";
import { FileUpIcon } from "lucide-react";
import { TID_LIBRARY_DROP } from "@mcode/shared/test-ids";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { readLibraryDrop, type LibraryDrop } from "./libraryImportPlan.js";

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

/** 整页都能接收拖入的文件。 */
export function LibraryDropZone({
  onDropFiles,
  children,
  ...props
}: Omit<ComponentProps<"div">, "onDrop"> & {
  onDropFiles: (drop: LibraryDrop) => void;
  children: ReactNode;
}) {
  const { intl } = useMcodeIntl();
  const [dragging, setDragging] = useState(false);

  // 拖出窗口或在别处松手时收不到本元素的 dragleave，遮罩会一直盖着页面。
  useEffect(() => {
    if (!dragging) return;
    const stop = () => setDragging(false);
    window.addEventListener("drop", stop);
    window.addEventListener("dragend", stop);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("drop", stop);
      window.removeEventListener("dragend", stop);
      window.removeEventListener("blur", stop);
    };
  }, [dragging]);

  return (
    <div
      {...props}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node && event.currentTarget.contains(next))) setDragging(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDragging(false);
        onDropFiles(readLibraryDrop(event.dataTransfer));
      }}
    >
      {children}
      {dragging ? (
        <div
          className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border-hover bg-popover text-center"
          data-testid={TID_LIBRARY_DROP}
        >
          <FileUpIcon className="size-6 text-foreground-subtle" aria-hidden="true" />
          <p className="text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "library.import.drop" })}
          </p>
          <p className="px-6 text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "library.import.formats" })}
          </p>
        </div>
      ) : null}
    </div>
  );
}
