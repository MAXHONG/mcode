import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { IConnectorsService } from "@mcode/services";
import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorFeature,
  ConnectorLogin,
  ConnectorLoginInput,
  ConnectorSource,
  ConnectorsOverview,
} from "@mcode/shared";
import { captureFocusOrigin, returnFocus, type FocusOrigin } from "@/panel-kit/index.js";
import type { ConnectionsSettingsProps } from "./contract.js";
import { useConnectorErrorToast } from "./connectorErrors.js";
import type { LoginOutcome } from "./connectorGrants.js";

type OpenLibrary = NonNullable<ConnectionsSettingsProps["onOpenLibrary"]>;

export type ConnectionsDialog =
  | {
      kind: "connect";
      connector: ConnectorDescriptor;
      account: ConnectorAccount | null;
      /** 补授权时先勾上哪几类；不填时只勾上缺的。 */
      features?: readonly ConnectorFeature[];
    }
  | { kind: "login"; connector: ConnectorDescriptor; login: ConnectorLogin }
  | {
      kind: "sources";
      connector: ConnectorDescriptor;
      accountId: string;
      /** 登录刚成功时一并说明结果。 */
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
  /** 弹窗完全关掉后调用：焦点回到打开它的按钮。 */
  returnDialogFocus(): void;
  /** 执行一次写操作并重读概况；失败时提示原因并返回 false。 */
  run(action: string, task: (service: IConnectorsService) => Promise<unknown>): Promise<boolean>;
  beginLogin(connector: ConnectorDescriptor, input: ConnectorLoginInput): Promise<boolean>;
  /** 取消进行中的登录，或收起已经有结果的。 */
  dismissLogin(loginId: string): Promise<void>;
  /** 正在收起的登录，界面立即不再显示，不等下一次读取。 */
  dismissing: ReadonlySet<string>;
  onOpenLibrary: OpenLibrary | null;
  onOpenInbox: (() => void) | null;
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
  onOpenInbox,
}: {
  service: IConnectorsService;
  overview: ConnectorsOverview;
  refresh(): Promise<void>;
  onOpenLibrary: OpenLibrary | null;
  onOpenInbox: (() => void) | null;
}): ConnectionsController {
  const showError = useConnectorErrorToast();
  const [dialog, setDialog] = useState<ConnectionsDialog | null>(null);
  const [dismissing, setDismissing] = useState<ReadonlySet<string>>(new Set());
  const dialogOrigin = useRef<FocusOrigin | null>(null);
  const [actionOrigin, setActionOrigin] = useState<FocusOrigin | null>(null);
  const isOpen = dialog !== null;

  // 同一个弹窗里换步骤时，焦点要回去的仍是最初打开它的地方。
  const rememberOrigin = useCallback(() => {
    if (!isOpen) dialogOrigin.current = captureFocusOrigin();
  }, [isOpen]);
  const show = useCallback(
    (next: ConnectionsDialog) => {
      rememberOrigin();
      setDialog(next);
    },
    [rememberOrigin],
  );
  const run = useCallback<ConnectionsController["run"]>(
    async (action, task) => {
      const origin = captureFocusOrigin();
      let done = false;
      try {
        await task(service);
        done = true;
      } catch (error) {
        showError(action, error);
      }
      if (done) await refresh();
      setActionOrigin(origin);
      return done;
    },
    [refresh, service, showError],
  );
  // 等待期间按钮是禁用的，操作之后可能已经不在，浏览器都会丢掉焦点。等界面更新完再找回来。
  useEffect(() => returnFocus(actionOrigin), [actionOrigin]);
  const beginLogin = useCallback<ConnectionsController["beginLogin"]>(
    async (connector, input) => {
      rememberOrigin();
      let login: ConnectorLogin | null = null;
      const started = await run("login", async (connectors) => {
        login = await connectors.beginLogin(input);
      });
      if (started && login) setDialog({ kind: "login", connector, login });
      return started;
    },
    [rememberOrigin, run],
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
  const returnDialogFocus = useCallback(() => returnFocus(dialogOrigin.current), []);

  return useMemo(
    () => ({
      service,
      overview,
      dialog,
      show,
      close,
      returnDialogFocus,
      run,
      beginLogin,
      dismissLogin,
      dismissing,
      onOpenLibrary,
      onOpenInbox,
    }),
    [
      beginLogin,
      close,
      dialog,
      dismissLogin,
      dismissing,
      onOpenInbox,
      onOpenLibrary,
      overview,
      returnDialogFocus,
      run,
      service,
      show,
    ],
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
