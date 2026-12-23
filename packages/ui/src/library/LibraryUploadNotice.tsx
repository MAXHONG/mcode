import {
  TID_LIBRARY_UPLOAD_NOTICE,
  TID_LIBRARY_UPLOAD_NOTICE_CONFIRM,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

/** 上传的文件会在运行 mcode 的电脑上留下副本，第一次上传前先让用户确认。 */
export function LibraryUploadNotice({
  count,
  storageDir,
  onConfirm,
  onCancel,
}: {
  count: number;
  storageDir: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { intl } = useMcodeIntl();
  return (
    <Dialog open={count > 0} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="sm:max-w-md" data-testid={TID_LIBRARY_UPLOAD_NOTICE}>
        <DialogHeader>
          <DialogTitle>{intl.formatMessage({ id: "library.upload.title" })}</DialogTitle>
          <DialogDescription>
            {intl.formatMessage({ id: "library.upload.description" })}
          </DialogDescription>
        </DialogHeader>
        {storageDir ? (
          <p className="break-all rounded-xl bg-surface p-3 font-mono text-ui-sm text-foreground-subtle select-text">
            {storageDir}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button type="button" data-testid={TID_LIBRARY_UPLOAD_NOTICE_CONFIRM} onClick={onConfirm}>
            {intl.formatMessage({ id: "library.upload.confirm" }, { count })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
