import type { ConnectorDescriptor, ConnectorLogin } from "@mcode/shared";
import { TID_CONNECTIONS_LOGIN, testId } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { ConnectorFacts } from "./ConnectDialog.js";
import { useConnections } from "./connectionsController.js";
import { grantsOf, initialGrants } from "./connectorGrants.js";
import { useLibraryReader } from "./useLibraryReader.js";

/** 点了“连接”就直接到登录页，没有先看过说明的那种登录。 */
export function startsWithoutFacts(connector: ConnectorDescriptor, login: ConnectorLogin): boolean {
  return login.accountId === null && initialGrants(connector).length > 0;
}

/** 会读什么、存在哪里、内容会不会发给 AI。连上以后会自动开始同步，所以登录之前就要写明。 */
export function LoginIntro({
  connector,
  login,
  larger,
}: {
  connector: ConnectorDescriptor;
  login: ConnectorLogin;
  /** 页面放大了：地方留给页面，按钮在底栏。 */
  larger: boolean;
}) {
  const { intl } = useMcodeIntl();
  const reader = useLibraryReader();
  const documents = new Set(grantsOf(connector, "documents").map(({ id }) => id));
  // 自己选了修改、收消息的，在选的时候已经看过各自的说明，这里再写“只读取”就不对了。
  const readsOnly = login.grants.every((id) => documents.has(id));
  if (!readsOnly && larger) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {readsOnly ? (
        <p
          className={cn(
            "min-w-0 text-ui-sm text-foreground-subtle",
            larger ? "line-clamp-2" : "basis-80 grow",
          )}
        >
          {intl.formatMessage(
            { id: `connections.login.intro.${reader.state}` },
            reader.state === "selected" ? { model: reader.modelId } : undefined,
          )}
        </p>
      ) : null}
      {larger ? null : (
        // 换行之后按钮的文字和上面的说明对齐。
        <div className="-mx-2.5">
          <LoginIntroActions connector={connector} login={login} />
        </div>
      )}
    </div>
  );
}

/** 想先看清楚，或想一次多授权几项的人从这里走；不想看的直接登录。 */
export function LoginIntroActions({
  connector,
  login,
}: {
  connector: ConnectorDescriptor;
  login: ConnectorLogin;
}) {
  const { intl } = useMcodeIntl();
  const { show, dismissLogin } = useConnections();
  const text = (id: string) => intl.formatMessage({ id: `connections.login.${id}` });
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            data-testid={testId(TID_CONNECTIONS_LOGIN, "details")}
          >
            {text("details")}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          collisionPadding={12}
          aria-label={text("details")}
          className="max-h-(--radix-popover-content-available-height) w-[min(32rem,calc(100vw-2rem))] overflow-y-auto p-4"
        >
          <ConnectorFacts connector={connector} />
        </PopoverContent>
      </Popover>
      {/* 已经存下一项以后，再加的授权在账号里补。 */}
      {login.connected ? null : (
        <Button
          type="button"
          variant="ghost"
          data-testid={testId(TID_CONNECTIONS_LOGIN, "scope")}
          onClick={() => {
            show({ kind: "connect", connector, account: null });
            void dismissLogin(login.id);
          }}
        >
          {text("scope")}
        </Button>
      )}
    </div>
  );
}
