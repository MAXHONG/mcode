import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { IConnectorsService } from "@mcode/services";
import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorFeature,
  ConnectorLogin,
  ConnectorLoginInput,
  ConnectorPluginEntry,
  ConnectorSource,
  ConnectorsOverview,
} from "@mcode/shared";
import {
  captureFocusOrigin,
  returnFocus,
  useFocusAfterAction,
  type FocusOrigin,
} from "@/panel-kit/index.js";
import type { ConnectionsSettingsProps } from "./contract.js";
import { useConnectorErrorToast } from "./connectorErrors.js";
import { initialGrants } from "./connectorGrants.js";
import { isLoginOngoing } from "./connectorView.js";

type OpenLibrary = NonNullable<ConnectionsSettingsProps["onOpenLibrary"]>;

/** 为什么打开选择窗口：add 加新的；first 刚登录完，可以以后再选；change 改自动选好的，也能取消。 */
export type SourcesPurpose = "add" | "first" | "change";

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
      purpose: SourcesPurpose;
    }
  | { kind: "stop-source"; account: ConnectorAccount; source: ConnectorSource }
  | { kind: "remove-account"; account: ConnectorAccount }
  | { kind: "sync-settings"; account: ConnectorAccount }
  | { kind: "excluded"; accountId: string }
  | {
      kind: "plugin-review";
      entry: ConnectorPluginEntry;
      /** 用户点按钮时插件又变了，这里已经换成新的内容。 */
      replaced: boolean;
    };

export interface ConnectionsController {
  service: IConnectorsService;
  overview: ConnectorsOverview;
  dialog: ConnectionsDialog | null;
  show(dialog: ConnectionsDialog): void;
  /** 等结果时用户可能已经关掉或换了弹窗：现在显示的还是 from 才换成 next，null 表示关掉。 */
  replace(from: ConnectionsDialog, next: ConnectionsDialog | null): void;
  close(): void;
  /** 弹窗完全关掉后调用，last 是最后显示的那一步：焦点回到打开它的按钮。 */
  returnDialogFocus(last: ConnectionsDialog | null): void;
  /** 重读概况。 */
  refresh(): Promise<void>;
  /** 执行一次写操作并重读概况；失败时提示原因并返回 false。 */
  run(action: string, task: (service: IConnectorsService) => Promise<unknown>): Promise<boolean>;
  beginLogin(connector: ConnectorDescriptor, input: ConnectorLoginInput): Promise<boolean>;
  /** 第一次连接：直接打开登录。没有标默认授权的连接器先看说明；上次登录到一半的接着来。 */
  connect(connector: ConnectorDescriptor): Promise<void>;
  /** 取消进行中的登录，或收起已经有结果的。 */
  dismissLogin(loginId: string): Promise<void>;
  /** 正在收起的登录，界面立即不再显示，不等下一次读取。 */
  dismissing: ReadonlySet<string>;
  onOpenLibrary: OpenLibrary | null;
  onOpenInbox: (() => void) | null;
  onOpenPluginStore: (() => void) | null;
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
  onOpenPluginStore = null,
}: {
  service: IConnectorsService;
  overview: ConnectorsOverview;
  refresh(): Promise<void>;
  onOpenLibrary: OpenLibrary | null;
  onOpenInbox: (() => void) | null;
  onOpenPluginStore?: (() => void) | null;
}): ConnectionsController {
  const showError = useConnectorErrorToast();
  const [dialog, setDialog] = useState<ConnectionsDialog | null>(null);
  const [dismissing, setDismissing] = useState<ReadonlySet<string>>(new Set());
  const dialogOrigin = useRef<FocusOrigin | null>(null);
  const focusAfter = useFocusAfterAction();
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
    (action, task) =>
      focusAfter(async () => {
        try {
          await task(service);
        } catch (error) {
          showError(action, error);
          return false;
        }
        await refresh();
        return true;
      }),
    [focusAfter, refresh, service, showError],
  );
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
  const connect = useCallback<ConnectionsController["connect"]>(
    async (connector) => {
      const unfinished = overview.logins.find(
        (login) =>
          login.connectorId === connector.id &&
          login.accountId === null &&
          !login.connected &&
          !dismissing.has(login.id) &&
          isLoginOngoing(login),
      );
      const grants = initialGrants(connector);
      if (unfinished) show({ kind: "login", connector, login: unfinished });
      else if (grants.length === 0) show({ kind: "connect", connector, account: null });
      else await beginLogin(connector, { connectorId: connector.id, accountId: null, grants });
    },
    [beginLogin, dismissing, overview.logins, show],
  );
  const dismissLogin = useCallback(
    async (loginId: string) => {
      setDismissing((previous) => new Set(previous).add(loginId));
      await run("dismiss-login", (connectors) => connectors.dismissLogin({ loginId }));
      setDismissing((previous) => new Set([...previous].filter((id) => id !== loginId)));
    },
    [run],
  );
  const replace = useCallback<ConnectionsController["replace"]>(
    (from, next) => setDialog((current) => (current === from ? next : current)),
    [],
  );
  const close = useCallback(() => setDialog(null), []);
  const returnDialogFocus = useCallback((last: ConnectionsDialog | null) => {
    const origin = dialogOrigin.current;
    const moved = origin && last && movedPlace(origin, last);
    returnFocus(moved ? { ...origin, regions: [moved] } : origin);
  }, []);

  return useMemo(
    () => ({
      service,
      overview,
      dialog,
      show,
      replace,
      close,
      returnDialogFocus,
      refresh,
      run,
      beginLogin,
      connect,
      dismissLogin,
      dismissing,
      onOpenLibrary,
      onOpenInbox,
      onOpenPluginStore,
    }),
    [
      beginLogin,
      close,
      connect,
      dialog,
      dismissLogin,
      dismissing,
      onOpenInbox,
      onOpenLibrary,
      onOpenPluginStore,
      overview,
      refresh,
      replace,
      returnDialogFocus,
      run,
      service,
      show,
    ],
  );
}

const PLACE_SELECTOR = "[data-connector-id]";

/** 允许之后，插件里的连接器从列表换到了自己的卡片，原来的那一行已经没有了。 */
function movedPlace({ regions }: FocusOrigin, last: ConnectionsDialog): Element | undefined {
  if (regions.some((region) => region.isConnected && region.closest(PLACE_SELECTOR))) return;
  const id =
    last.kind === "plugin-review"
      ? last.entry.id
      : "connector" in last
        ? last.connector.id
        : undefined;
  return [...document.querySelectorAll<HTMLElement>(PLACE_SELECTOR)].find(
    ({ dataset }) => dataset.connectorId === id,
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
