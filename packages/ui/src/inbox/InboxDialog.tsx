import type { ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useDialogFocusReturn } from "./useDialogFocusReturn.js";

/** 收件箱的弹窗：标题和按钮固定，中间会变长的部分滚动，矮窗口里按钮也一直看得见。 */
export function InboxDialog({
  open,
  onClose,
  title,
  description,
  footer,
  testId,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  footer: ReactNode;
  testId: string;
  children: ReactNode;
}) {
  const returnDialogFocus = useDialogFocusReturn(open);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg"
        data-testid={testId}
        onCloseAutoFocus={returnDialogFocus}
        {...(description ? {} : { "aria-describedby": undefined })}
      >
        <DialogHeader>
          <DialogTitle className="pr-8">{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-0.5">
          {children}
        </div>
        <DialogFooter className="flex-row flex-wrap items-center justify-end">
          {footer}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
