import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { IConnectorsService } from "@mcode/services";
import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorLogin,
  ConnectorLoginInput,
  ConnectorSource,
  ConnectorsOverview,
} from "@mcode/shared";
import { useConnectorErrorToast } from "./connectorErrors.js";

/** 登录刚成功时要在选择知识库的弹窗里一并说明的事。 */
export interface LoginOutcome {
  missingGrants: string[];
  note: string | null;
}

export type ConnectionsDialog =
  | { kind: "connect"; connector: ConnectorDescriptor; account: ConnectorAccount | null }
  | { kind: "login"; connector: ConnectorDescriptor; login: ConnectorLogin }
  | {
      kind: "sources";
      connector: ConnectorDescriptor;
      accountId: string;
      outcome: LoginOutcome | null;
    }
  | { kind: "stop-source"; account: ConnectorAccount; source: ConnectorSource }
  | { kind: "remove-account"; account: ConnectorAccount }
  | { kind: "sync-settings"; account: ConnectorAccount }
  | { kind: "excluded"; accountId: string };

export interface ConnectionsController {
  service: IConnectorsService;
  overview: ConnectorsOverview;
  dialog: ConnectionsDialog | null;
  show(dialog: ConnectionsDialog): void;
  close(): void;
  /** 执行一次写操作并重读概况；失败时提示原因并返回 false。 */
  run(action: string, task: (service: IConnectorsService) => Promise<unknown>): Promise<boolean>;
  beginLogin(connector: ConnectorDescriptor, input: ConnectorLoginInput): Promise<boolean>;
  /** 取消进行中的登录，或收起已经有结果的。 */
  dismissLogin(loginId: string): Promise<void>;
  /** 正在收起的登录，界面立即不再显示，不等下一次读取。 */
  dismissing: ReadonlySet<string>;
  onOpenLibrary: (() => void) | null;
}

export const ConnectionsContext = createContext<ConnectionsController | null>(null);

export function useConnections(): ConnectionsController {
  const controller = useContext(ConnectionsContext);
  if (!controller) throw new Error("useConnections 必须在 ConnectionsSettings 内使用");
  return controller;
}

export function useConnectionsController({
  service,
  overview,
  refresh,
  onOpenLibrary,
}: {
  service: IConnectorsService;
  overview: ConnectorsOverview;
  refresh(): Promise<void>;
  onOpenLibrary: (() => void) | null;
}): ConnectionsController {
  const showError = useConnectorErrorToast();
  const [dialog, setDialog] = useState<ConnectionsDialog | null>(null);
  const [dismissing, setDismissing] = useState<ReadonlySet<string>>(new Set());

  const run = useCallback<ConnectionsController["run"]>(
    async (action, task) => {
      try {
        await task(service);
      } catch (error) {
        showError(action, error);
        return false;
      }
      await refresh();
      return true;
    },
    [refresh, service, showError],
  );
  const beginLogin = useCallback<ConnectionsController["beginLogin"]>(
    async (connector, input) => {
      let login: ConnectorLogin | null = null;
      const started = await run("login", async (connectors) => {
        login = await connectors.beginLogin(input);
      });
      if (started && login) setDialog({ kind: "login", connector, login });
      return started;
    },
    [run],
  );
  const dismissLogin = useCallback(
    async (loginId: string) => {
      setDismissing((previous) => new Set(previous).add(loginId));
      await run("dismiss-login", (connectors) => connectors.dismissLogin({ loginId }));
      setDismissing((previous) => new Set([...previous].filter((id) => id !== loginId)));
    },
    [run],
  );
  const close = useCallback(() => setDialog(null), []);

  return useMemo(
    () => ({
      service,
      overview,
      dialog,
      show: setDialog,
      close,
      run,
      beginLogin,
      dismissLogin,
      dismissing,
      onOpenLibrary,
    }),
    [beginLogin, close, dialog, dismissLogin, dismissing, onOpenLibrary, overview, run, service],
  );
}

/** 按钮等待结果期间禁用，避免同一操作发两次。 */
export function usePending(): [boolean, (task: () => Promise<unknown>) => Promise<void>] {
  const [pending, setPending] = useState(false);
  const track = useCallback(async (task: () => Promise<unknown>) => {
    setPending(true);
    try {
      await task();
    } finally {
      setPending(false);
    }
  }, []);
  return [pending, track];
}
