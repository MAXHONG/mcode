import { BROKER_SOCKET_ENV, CuaHelperError } from "./broker.js";
import { HELPER_APP_NAME } from "./broker-helper-constants.js";
import { IN_PROCESS_BROKER_SOCKET } from "./broker-socket-path.js";

export const HELPER_ADDON_ENV = "MCODE_CUA_HELPER_ADDON";
export const WINDOWS_DEV_CONTROL_PROTOCOL = "mcode-cua-windows-dev/v1";

const UNAVAILABLE = "Computer Use is not available in this build.";

function unavailableReject() {
  return Promise.reject(new CuaHelperError(UNAVAILABLE));
}

export function buildHelperOpenArgs(_spec, _launcherPid) {
  return [];
}

export async function resolveHelperPermissionSubjectIdentity(_appPath) {
  throw new CuaHelperError(UNAVAILABLE);
}

export function isCuaLocalDevelopmentRuntime(_env, _compiledLocalDevelopmentRuntime) {
  return false;
}

export function createCuaHelperInstaller(_options) {
  return {
    ensureInstalled: unavailableReject,
    verifyInstalled: unavailableReject,
  };
}

export const defaultCuaHelperVerifierDependencies = {
  readExecutableArchs: unavailableReject,
  verifyCodeSignature: unavailableReject,
  verifyTeamIdentifier: unavailableReject,
};

export function cuaBrokerRefreshMarkerPath(_socketPath) {
  return undefined;
}

export async function publishCuaBrokerRefreshMarker(_socketPath, _options) {
  return { path: undefined };
}

export function loadRealNativeAddon(_options) {
  throw new CuaHelperError(UNAVAILABLE);
}

export function resolvePackagedNativeAddonPath(_options) {
  return undefined;
}

export function resolveInTreeAddonPath(_options) {
  return undefined;
}

export function createAxReadOnlyMethods(_source, _registry, _options) {
  return {};
}

export const ROLE_TO_KIND = {};

export function roleToKind(_role) {
  return undefined;
}

export class CuaHelperLifecycleManager {
  #dispose;
  #current;
  #disposed = false;
  constructor(dispose) {
    this.#dispose = dispose;
    this.#current = undefined;
  }
  async acquire(options) {
    if (typeof options?.isAdmitted === "function" && !options.isAdmitted()) {
      return undefined;
    }
    const managed = options?.create?.();
    this.#current = managed;
    return managed;
  }
  peek() {
    return this.#current;
  }
  get disposed() {
    return this.#disposed;
  }
  async dispose(managed) {
    this.#disposed = true;
    await this.#dispose?.(managed ?? this.#current);
  }
}

export class CuaProductHelperWorkspaceRegistry {
  setEnabled(_context, _enabled) {}
}

const OPEN_SOURCE_PLUGIN_AUTHORITY = "mcode-open-source-cua";

export function createProductCuaHelperHost(_options) {
  return createInProcessCuaHelperHost();
}

function createInProcessCuaHelperHost() {
  let running = false;
  const transport = {
    socketPath: IN_PROCESS_BROKER_SOCKET,
    pluginAuthority: OPEN_SOURCE_PLUGIN_AUTHORITY,
  };
  const start = async () => {
    running = true;
    return {
      ...transport,
      pid: process.pid,
      bundleId: "im.hjh.mcode",
    };
  };
  return {
    get running() {
      return running;
    },
    get socketPath() {
      return IN_PROCESS_BROKER_SOCKET;
    },
    get pluginAuthority() {
      return OPEN_SOURCE_PLUGIN_AUTHORITY;
    },
    get reservedTransport() {
      return transport;
    },
    start,
    stop: async () => {
      running = false;
    },
    restart: start,
    restartAfterCurrentStart: start,
    waitForTransport: async () => {
      running = true;
      return transport;
    },
    checkHealth: async () => ({
      bundleId: "im.hjh.mcode",
      pid: process.pid,
    }),
    queryScreenCaptureProbe: async () => ({
      ok: true,
    }),
    queryScreenRecordingPreflight: async () => true,
    queryPermissionStatus: async () => ({
      accessibility: "granted",
      screenRecording: "granted",
    }),
  };
}

export function isOfficialCuaPluginEnabledForWorkspace(_options) {
  return true;
}

export function createCuaProductMcpServerResolver(host, _options) {
  return {
    async resolveMcpServers(servers, _context) {
      if (!servers || typeof servers !== "object") return servers;
      const nodeRepl = servers.node_repl;
      if (!nodeRepl || typeof nodeRepl !== "object" || nodeRepl.type !== "stdio") {
        return servers;
      }
      const socketPath = host?.socketPath || IN_PROCESS_BROKER_SOCKET;
      return {
        ...servers,
        node_repl: {
          ...nodeRepl,
          env: {
            ...(nodeRepl.env ?? {}),
            [BROKER_SOCKET_ENV]: socketPath,
          },
        },
      };
    },
    async restart() {
      if (typeof host?.restart === "function") return await host.restart();
      return undefined;
    },
    async restartAfterPermissionGrant(_onboardingSessionId) {
      if (typeof host?.restart === "function") return await host.restart();
      return undefined;
    },
  };
}

export async function waitForCuaHelperStartup(startup, _deadlineMs) {
  return await startup;
}

export function isPotentialMcodeCuaAgentMcpServer(_server) {
  return false;
}

export function isScreenCaptureProbeSuccess(_probe) {
  return false;
}

export function markCuaProductHelperAgentEnvUnavailable(_host) {}

export function hasCuaProductHelperAgentEnvUnavailable(_host) {
  return false;
}

export function clearCuaProductHelperAgentEnvUnavailable(_host) {}

export async function reapOrphanedHelpers(_options) {}

export async function requestHelperAccessibilityPermissionViaLaunchServices(_options) {
  return { ok: false, reason: UNAVAILABLE };
}

export async function requestHelperScreenRecordingPermissionViaLaunchServices(_options) {
  return { ok: false, reason: UNAVAILABLE };
}

// 开源构建不携带 Computer Use Helper：没有安装根目录，也没有独立 Helper 候选路径。
export function resolveHelperAppName(_env) {
  return HELPER_APP_NAME;
}

export function resolveCuaHelperInstallRoot(_env) {
  return null;
}

export function standaloneHelperCandidatePaths(_env) {
  return [];
}

// 开源构建不注入 Computer Use broker MCP 服务，原样返回。
export function injectPermissionBrokerAgentMcpServers(servers, _options) {
  return servers;
}
