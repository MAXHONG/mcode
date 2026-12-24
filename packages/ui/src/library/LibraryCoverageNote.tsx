import { Fragment, useState } from "react";
import type { LibraryCoverage } from "@mcode/shared";
import { TID_LIBRARY_COVERAGE, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  ConnectorSignIn,
  useGrantRequest,
  type ConnectorSignInRequest,
} from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useLibraryProductName } from "./useLibraryProductName.js";

/** 说明里的一项对应哪些文档；connector 是这次没有连上的产品。 */
export type LibraryCoverageGroup =
  | "notReady"
  | "missing"
  | "noAccess"
  | "changed"
  | "listed"
  | { connector: string };

interface CoverageLine {
  id: string;
  /** 每一项前后的说明文字。 */
  before?: string;
  after?: string;
  parts: Array<{ key: string; label: string; group: LibraryCoverageGroup }>;
}

interface LibraryCoverageNoteProps {
  coverage: LibraryCoverage | null;
  onShowDocuments: (group: LibraryCoverageGroup) => void;
}

/** 没有算进答案的文档必须写出来，否则会被当成“没有”。每一项都能点到对应的文档。 */
export function LibraryCoverageNote(props: LibraryCoverageNoteProps) {
  const [signIn, setSignIn] = useState<ConnectorSignInRequest | null>(null);
  return (
    <>
      <CoverageNote {...props} onAuthorize={setSignIn} />
      {/* 一个对话里有很多条回答，点了授权才打开登录。 */}
      {signIn ? <ConnectorSignIn request={signIn} onSucceeded={NOTHING_TO_DO} /> : null}
    </>
  );
}

const NOTHING_TO_DO = () => {};

function CoverageNote({
  coverage,
  onShowDocuments,
  onAuthorize,
}: LibraryCoverageNoteProps & { onAuthorize: (request: ConnectorSignInRequest) => void }) {
  const { intl } = useMcodeIntl();
  const grantRequest = useGrantRequest();
  const productName = useLibraryProductName();
  if (!coverage) return null;
  const text = (id: string) => intl.formatMessage({ id: `library.coverage.${id}` });
  // 4.4 保存的回答没有在线文档的几项，按 0 处理。
  const { notReady, missing, changed, noAccess = 0, listed = 0, offlineConnectors = [] } = coverage;
  const { incompleteTables = 0, unauthorized = [] } = coverage;
  const unauthorizedCount = unauthorized.reduce((sum, { documents }) => sum + documents, 0);
  // 回答以后补上了授权的不再列出按钮。
  const lacking = unauthorized.flatMap(({ connector, accountId, grant }) => {
    const request = grantRequest(connector, accountId, grant ?? undefined);
    return request ? [request] : [];
  });
  const counted = (
    key: "notReady" | "missing" | "noAccess" | "unauthorized" | "changed" | "listed",
    count: number,
  ): CoverageLine["parts"] =>
    count > 0
      ? [
          {
            key,
            label: intl.formatMessage({ id: `library.coverage.${key}` }, { count }),
            group: key === "unauthorized" ? "noAccess" : key,
          },
        ]
      : [];
  const lines: CoverageLine[] = [
    {
      id: "excluded",
      before: text("excluded"),
      parts: [
        ...counted("notReady", notReady),
        ...counted("missing", missing),
        ...counted("noAccess", noAccess - unauthorizedCount),
      ],
    },
    {
      id: "unauthorized",
      after: text(lacking.length > 0 ? "unauthorizedHint" : "unauthorizedNote"),
      parts: counted("unauthorized", unauthorizedCount),
    },
    { id: "outdated", before: text("outdated"), parts: counted("changed", changed) },
    {
      id: "offline",
      before: text("offline"),
      after: text("offlineNote"),
      parts: offlineConnectors.map((connector) => ({
        key: connector,
        label: productName(connector),
        group: { connector },
      })),
    },
    { id: "listed", parts: counted("listed", listed) },
  ];
  const visible = lines.filter((line) => line.parts.length > 0);
  if (visible.length === 0 && incompleteTables === 0) return null;

  return (
    <PanelNotice
      // 在线文档大多只登记了标题，有几类也不是一开始就授权的：很常见，单独出现时不用警告色。
      tone={
        incompleteTables === 0 &&
        visible.every(({ id }) => id === "listed" || id === "unauthorized")
          ? "neutral"
          : "warning"
      }
      data-testid={TID_LIBRARY_COVERAGE}
      action={
        lacking.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {lacking.map(({ name, request }) => (
              <Button
                key={`${request.accountId}-${request.grants?.join()}`}
                type="button"
                variant="outline"
                data-testid={testId(TID_LIBRARY_COVERAGE, "authorize")}
                onClick={() => onAuthorize(request)}
              >
                {intl.formatMessage({ id: "library.notice.authorize" }, { grant: name })}
              </Button>
            ))}
          </div>
        ) : null
      }
    >
      {visible.map((line) => (
        <p key={line.id}>
          {line.before}
          {line.parts.map((part, index) => (
            <Fragment key={part.key}>
              {index > 0 ? intl.formatMessage({ id: "common.listSeparator" }) : null}
              <Button
                type="button"
                variant="link"
                className="h-auto px-0 text-ui-sm text-inherit underline"
                onClick={() => onShowDocuments(part.group)}
              >
                {part.label}
              </Button>
            </Fragment>
          ))}
          {line.after}
        </p>
      ))}
      {incompleteTables > 0 ? (
        <p>
          {intl.formatMessage(
            { id: "library.coverage.incompleteTables" },
            { count: incompleteTables },
          )}
        </p>
      ) : null}
    </PanelNotice>
  );
}
