import type { ReactNode } from "react";

/** 消息以外的几个标签：同一条内容宽度，说明在左、主要操作在右，下面是内容。 */
export function InboxSectionPage({
  description,
  action,
  children,
}: {
  description: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-4xl flex-col gap-4 px-4 py-4 @xl/inbox:px-6 @xl/inbox:py-6">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <p className="max-w-2xl min-w-60 flex-1 text-ui-base leading-6 text-foreground-subtle">
            {description}
          </p>
          {action}
        </div>
        {children}
      </div>
    </div>
  );
}
