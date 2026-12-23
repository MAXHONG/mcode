import type { ReactNode } from "react";
import {
  CheckIcon,
  FileUpIcon,
  FolderUpIcon,
  LinkIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import {
  TID_LIBRARY_GUIDE,
  TID_LIBRARY_GUIDE_ASK,
  TID_LIBRARY_GUIDE_CONNECT,
  TID_LIBRARY_GUIDE_IMPORT,
  TID_LIBRARY_GUIDE_MODEL,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { openConnectionsSettings, useConnectorsSummary } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

/** 首次使用的三步。做完的步骤打勾，仍可再次点击。 */
export function LibrarySetupGuide({
  hasModel,
  hasDocuments,
  hasAsked,
  importing,
  onOpenModels,
  onImportFiles,
  onImportFolders,
  onAsk,
}: {
  hasModel: boolean;
  hasDocuments: boolean;
  hasAsked: boolean;
  importing: boolean;
  onOpenModels: () => void;
  onImportFiles: () => void;
  onImportFolders: (() => void) | null;
  onAsk: () => void;
}) {
  const { intl, locale } = useMcodeIntl();
  const connectors = useConnectorsSummary();
  const canConnect =
    connectors.available && connectors.accounts === 0 && connectors.products.length > 0;
  const text = (id: string) => intl.formatMessage({ id: `library.${id}` });
  // 主按钮只给当前该做的一步，避免三个按钮一样重。
  const current = !hasModel ? 1 : !hasDocuments ? 2 : 3;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid={TID_LIBRARY_GUIDE}>
      <div className="mx-auto flex min-h-full w-full max-w-xl flex-col justify-center gap-5 px-4 py-8 @xl/library:px-6">
        <div className="flex flex-col gap-1">
          <h2 className="text-ui-lg font-semibold text-foreground">{text("guide.title")}</h2>
          <p className="text-ui-base text-foreground-subtle">{text("guide.description")}</p>
        </div>
        <ol className="flex flex-col gap-3">
          <GuideStep
            index={1}
            done={hasModel}
            title={text("guide.model.title")}
            description={text("guide.model.description")}
          >
            <Button
              type="button"
              size="lg"
              variant={current === 1 ? "default" : "outline"}
              data-testid={TID_LIBRARY_GUIDE_MODEL}
              onClick={onOpenModels}
            >
              {text(hasModel ? "model.change" : "model.choose")}
            </Button>
          </GuideStep>
          <GuideStep
            index={2}
            done={hasDocuments}
            title={text("guide.import.title")}
            description={text(
              canConnect ? "guide.import.connectDescription" : "guide.import.description",
            )}
          >
            <Button
              type="button"
              size="lg"
              variant={current === 2 ? "default" : "outline"}
              disabled={importing}
              data-testid={TID_LIBRARY_GUIDE_IMPORT}
              onClick={onImportFiles}
            >
              <FileUpIcon data-icon="inline-start" aria-hidden="true" />
              {text("import.files")}
            </Button>
            {onImportFolders ? (
              <Button
                type="button"
                size="lg"
                variant="outline"
                disabled={importing}
                onClick={onImportFolders}
              >
                <FolderUpIcon data-icon="inline-start" aria-hidden="true" />
                {text("import.folders")}
              </Button>
            ) : null}
            {canConnect ? (
              <Button
                type="button"
                size="lg"
                variant="outline"
                data-testid={TID_LIBRARY_GUIDE_CONNECT}
                onClick={openConnectionsSettings}
              >
                <LinkIcon data-icon="inline-start" aria-hidden="true" />
                {intl.formatMessage(
                  { id: "library.guide.import.connect" },
                  {
                    products: new Intl.ListFormat(locale, { type: "disjunction" }).format(
                      connectors.products.map((product) => product.name),
                    ),
                  },
                )}
              </Button>
            ) : null}
          </GuideStep>
          <GuideStep
            index={3}
            done={hasAsked}
            title={text("guide.ask.title")}
            description={text("guide.ask.description")}
          >
            <Button
              type="button"
              size="lg"
              variant={current === 3 ? "default" : "outline"}
              disabled={!hasDocuments}
              data-testid={TID_LIBRARY_GUIDE_ASK}
              onClick={onAsk}
            >
              <MessageCircleQuestionIcon data-icon="inline-start" aria-hidden="true" />
              {text("guide.ask.action")}
            </Button>
          </GuideStep>
        </ol>
      </div>
    </div>
  );
}

function GuideStep({
  index,
  done,
  title,
  description,
  children,
}: {
  index: number;
  done: boolean;
  title: string;
  description: string;
  children: ReactNode;
}) {
  const { intl } = useMcodeIntl();
  return (
    <li className="flex gap-3 rounded-xl border border-card-border bg-card p-4">
      <span
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-full text-ui-sm font-medium tabular-nums",
          done
            ? "bg-success-surface text-success-surface-foreground"
            : "bg-tag text-foreground-subtle",
        )}
      >
        {done ? (
          <CheckIcon
            className="size-4"
            role="img"
            aria-label={intl.formatMessage({ id: "library.guide.done" })}
          />
        ) : (
          index
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-ui-base font-medium text-foreground">{title}</h3>
          <p className="text-ui-sm text-foreground-subtle">{description}</p>
        </div>
        <div className="flex flex-wrap gap-2">{children}</div>
      </div>
    </li>
  );
}
