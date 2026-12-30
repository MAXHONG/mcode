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
import {
  openConnectionsSettings,
  useConnectorsSummary,
  spaceLatin,
  type ConnectorsSummary,
} from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

/**
 * 第二步里和连接有关的下一步：
 * files 没有可以连接的产品，先导出再导入；connect 可以连接账号；signedOut 账号都退出了登录；
 * chooseSources 已连接但没有选知识库；registering 选了、文档还没登记出来；connected 已经有文档。
 */
type ImportGuide =
  | "files"
  | "connect"
  | "signedOut"
  | "chooseSources"
  | "registering"
  | "connected";

function importGuideOf(connectors: ConnectorsSummary, hasDocuments: boolean): ImportGuide {
  if (!connectors.available || connectors.products.length === 0) return "files";
  if (connectors.accounts === 0) return "connect";
  const signedIn = connectors.products.filter((product) => product.signedIn > 0);
  if (signedIn.length === 0) return "signedOut";
  if (signedIn.every((product) => product.sources.length === 0)) return "chooseSources";
  return hasDocuments ? "connected" : "registering";
}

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
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `library.${id}` }, values);
  // 主按钮只给当前该做的一步，避免三个按钮一样重。
  const current = !hasModel ? 1 : !hasDocuments ? 2 : 3;

  const importGuide = importGuideOf(connectors, hasDocuments);
  const connecting = importGuide === "connect";
  const products = new Intl.ListFormat(locale, {
    type: connecting ? "disjunction" : "conjunction",
  }).format(
    connectors.products
      .filter((product) => connecting || product.signedIn > 0)
      .map((product) => product.name),
  );
  // 已经连接了账号的人，下一步是选知识库，不是导入文件。
  const connectFirst = current === 2 && importGuide === "chooseSources";
  const connectButton =
    importGuide === "files" || importGuide === "connected" ? null : (
      <Button
        type="button"
        size="lg"
        variant={connectFirst ? "default" : "outline"}
        data-testid={TID_LIBRARY_GUIDE_CONNECT}
        onClick={openConnectionsSettings}
      >
        <LinkIcon data-icon="inline-start" aria-hidden="true" />
        {connecting
          ? spaceLatin(text("guide.import.connect", { products }))
          : text(
              importGuide === "chooseSources" ? "guide.import.chooseSources" : "connections.open",
            )}
      </Button>
    );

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
            description={spaceLatin(text(`guide.import.${importGuide}Description`, { products }))}
          >
            {connectFirst ? connectButton : null}
            <Button
              type="button"
              size="lg"
              variant={current === 2 && !connectFirst ? "default" : "outline"}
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
            {connectFirst ? null : connectButton}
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
