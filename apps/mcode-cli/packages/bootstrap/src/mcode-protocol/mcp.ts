import { createWorkspaceMcpTrust } from "../workspace-mcp-trust/index.js";
import {
  mcodeWorkspaceMcpTrustParamsSchema,
  type McodeWorkspaceMcpTrustResult,
} from "@mcode/shared";
import { createConfig, resolvePath } from "@mcode/adapters/config";
import type {
  Logger,
  McpConnectionSnapshot,
  McpPort,
  McpServerConfig,
  McpServerStatus,
  McpToolDescriptor,
} from "@mcode/contracts";
import {
  mcodeMcpListParamsSchema,
  mcodeMcpListResultSchema,
  type McodeMcpListResult,
} from "@mcode/shared";
import {
  listMcpServerStatuses,
  omitMcpServers,
  resolveTrustedOfficialCuaServerNames,
} from "../mcp-config.js";
import { StartupTimer, startupNow } from "../startup-logging.js";
import { getCliStorageRoot } from "../app/paths.js";
import { resolveStartupPlugins } from "../app/startup-marks.js";
import { protocolMcpServersToRuntimeMcpConfig } from "./protocol-mcp-config.js";
import { parseParams, type McodeProtocolAgentServerContext } from "./server-types.js";

const noopLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => noopLogger,
};

const MCP_OAUTH_AUTHORIZATION_STATUS_WAIT_MS = 5_000;
const MCP_OAUTH_AUTHORIZATION_STATUS_POLL_MS = 100;

// 只在有进行中的批次时复用其配置，避免每次进度查询都重新发现插件、读取清单。
// 归属是已经过工作区审核的设置端口，切换工作区后旧端口不再可达。
const activeBatches = new WeakMap<McpPort, () => Promise<McodeMcpListResult>>();
const initializedPluginSets = new WeakSet<McpPort>();

export async function listMcpServers(
  context: McodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<McodeMcpListResult> {
  const params = parseParams(mcodeMcpListParamsSchema, rawParams);
  const workingDirectory = params.workspace.workspacePath;
  if (params.progressive && params.mode === "status" && context.deps.mcpPort) {
    const current = settingsPorts.get(context.deps.mcpPort);
    if (
      current?.workspaceKey === params.workspace.workspaceKey &&
      !current.controller.signal.aborted
    ) {
      const read = activeBatches.get(current.port);
      if (read) return read();
    }
  }
  const configResult = createConfig({
    env: context.deps.env,
    workingDirectory,
  });
  const cliStorageRoot = getCliStorageRoot(resolvePath(configResult.config.storage.dir));
  const startupTimer = new StartupTimer(
    context.logger ?? noopLogger,
    {
      module: "bootstrap.mcode_protocol.mcp",
      workspaceKey: params.workspace.workspaceKey,
      workspacePath: params.workspace.workspacePath,
    },
    startupNow(),
  );
  const loadPlugins = async (): Promise<Record<string, McpServerConfig>> => {
    // 禁用插件时 discovery 的结果一定为空，不能先解包全部内置插件再丢弃。
    if (!configResult.config.plugins.enabled) return {};
    const outcome = await resolveStartupPlugins({
      cliStorageRoot,
      configResult,
      env: context.deps.env,
      logger: context.logger,
      options: {
        pluginPreparation: context.deps?.pluginPreparation,
        pluginDiscovery: context.deps?.pluginDiscovery,
        runtimeConfig: {
          memory: { workspaceIdentity: params.workspace.workspaceIdentity },
          remoteSessionId: params.workspace.remoteSessionId,
        },
      },
      startupTimer,
      workingDirectory,
    });
    return outcome.mcpServers;
  };
  const previous = context.deps.mcpPort && settingsPorts.get(context.deps.mcpPort);
  // 首次访问先登记自定义服务。已有插件集合的工作区仍整体刷新，不能暂时释放活跃插件。
  const deferPlugins = Boolean(
    params.progressive &&
    params.mode === "connect" &&
    params.mcpServers?.length &&
    context.deps.mcpPort?.synchronousLeaseRegistration &&
    configResult.config.plugins.enabled &&
    (previous?.workspaceKey !== params.workspace.workspaceKey ||
      !initializedPluginSets.has(previous.port)),
  );
  const pluginServers = deferPlugins ? {} : await loadPlugins();
  const explicitMcpServersProvided = params.mcpServers !== undefined;
  const explicitRuntimeMcp = protocolMcpServersToRuntimeMcpConfig(params.mcpServers);
  let configuredMcpServers = {
    ...pluginServers,
    // 设置页的本地 MCP 列表由 desktop main 解析 `.mcode` / `.agents` fallback，
    // session runtime 也使用这批 params.mcpServers。mcp/list 不能再只靠 agent createConfig，
    // 否则 `.agents` fallback 行会缺少 status snapshot 并被 UI 误标红。
    ...(explicitMcpServersProvided
      ? (explicitRuntimeMcp?.servers ?? {})
      : configResult.config.mcp.servers),
  };
  const trustedOfficialCuaServerNames = resolveTrustedOfficialCuaServerNames(
    configuredMcpServers,
    pluginServers,
  );
  const authority = createWorkspaceMcpTrust({
    workingDirectory,
    workspaceIdentity: params.workspace.workspaceIdentity,
    env: context.deps.env,
  });
  const reviews = await authority.inspect();
  const untrustedProjectMcpServers = new Set(
    Object.entries(reviews)
      .filter(([, review]) => !review.trusted)
      .map(([name]) => name),
  );
  for (const [name, config] of Object.entries(configuredMcpServers)) {
    if (!config.source && configResult.sources.mcp.serverSources[name] === "project") {
      configuredMcpServers[name] = { ...config, source: { kind: "workspace" } };
    } else if (!config.source && configResult.sources.mcp.serverSources[name] === "user") {
      configuredMcpServers[name] = { ...config, source: { kind: "user" } };
    }
  }
  const withReviews = async (statuses: Record<string, McpServerStatus>) => {
    for (const [name, review] of Object.entries(await authority.inspect())) {
      const config = configuredMcpServers[name];
      if (
        config?.source?.kind === "user" ||
        config?.source?.kind === "plugin" ||
        config?.source?.kind === "builtin"
      )
        continue;
      statuses[name] = {
        ...(statuses[name] ?? {
          status: "disconnected",
          transport: review.transport,
          toolCount: 0,
          updatedAt: new Date().toISOString(),
        }),
        ...(!review.configuredEnabled
          ? { status: "disabled" as const, toolCount: 0 }
          : !review.trusted
            ? { status: "untrusted" as const, toolCount: 0 }
            : {}),
        workspaceTrust: review,
      };
    }
    return statuses;
  };
  if (params.mode === "status") {
    // 只读轮询曾接管共享 lease，取消其他工作区的 OAuth；仅显式连接允许切换 owner。
    const cached = context.deps.mcpPort && settingsPorts.get(context.deps.mcpPort);
    const current = cached?.workspaceKey === params.workspace.workspaceKey ? cached : undefined;
    await current?.ready;
    let statuses = await listMcpServerStatuses(
      current && !current.controller.signal.aborted ? current.port : undefined,
      configuredMcpServers,
      untrustedProjectMcpServers,
    );
    // 读取期间被显式切换时，丢弃共享 lease 的迟到快照，避免串入新 owner 的状态。
    if (current?.controller.signal.aborted) {
      statuses = await listMcpServerStatuses(
        undefined,
        configuredMcpServers,
        untrustedProjectMcpServers,
      );
    }
    const reviewed = await withReviews(statuses);
    const tools =
      params.progressive && current && !current.controller.signal.aborted
        ? await current.port.listTools()
        : undefined;
    if (tools && current?.controller.signal.aborted) {
      return projectMcpListResult(
        await withReviews(
          await listMcpServerStatuses(undefined, configuredMcpServers, untrustedProjectMcpServers),
        ),
      );
    }
    return projectMcpListResult(reviewed, tools, configuredMcpServers);
  }

  const mcpPort = context.deps.mcpPort
    ? await settingsPort(context.deps.mcpPort, params.workspace.workspaceKey, authority)
    : undefined;
  if (mcpPort) {
    // OAuth 轮询已由 mode=status 隔离；默认/connect 必须继续执行 replace 收敛，
    // 否则任一 server 待授权时，配置新增/删除和 stale MCP 清理都会被跳过。
    // 默认/connect 模式服务的是设置页刷新这类"重新探测"诉求，而 mcpPort 是进程级
    // `protocol-settings` lease；不带 revalidate 时连接池会直接复用旧 entry 并返回陈旧快照，
    // 停掉的 HTTP MCP 会永远显示已连接（由 adapter 统一校验与恢复）。
    activeBatches.delete(mcpPort);
    if (!deferPlugins) initializedPluginSets.add(mcpPort);
    const registered = Promise.withResolvers<void>();
    const connectPromise = mcpPort.connectConfiguredServers(
      omitMcpServers(
        configuredMcpServers,
        untrustedProjectMcpServers,
        trustedOfficialCuaServerNames,
      ),
      {
        revalidate: true,
        ...(params.progressive ? { onRegistered: registered.resolve } : {}),
        workingDirectory,
        workspaceIdentity: params.workspace.workspaceIdentity,
      },
    );
    if (params.progressive) {
      // 等连接池确认租约已替换，不能靠延时猜测何时可以读取。每个握手仍由连接池独立推进。
      let pending = true;
      let preparingPlugins = deferPlugins;
      let failure: unknown;
      const finished = connectPromise.then(
        () => {
          pending = false;
        },
        (error: unknown) => {
          pending = false;
          failure = error;
        },
      );
      const read = async (): Promise<McodeMcpListResult> => {
        // 先取 pending。读取期间若刚好结束，下一次轮询会取到完整的终态。
        const handshakePending = pending || preparingPlugins;
        if (failure) {
          if (activeBatches.get(mcpPort) === read) activeBatches.delete(mcpPort);
          throw failure;
        }
        const statuses = await listMcpServerStatuses(
          mcpPort,
          configuredMcpServers,
          untrustedProjectMcpServers,
        );
        const reviewed = await withReviews(statuses);
        const tools = await mcpPort.listTools();
        if (
          activeBatches.get(mcpPort) !== read ||
          settingsPorts.get(context.deps.mcpPort!)?.port !== mcpPort
        ) {
          return projectMcpListResult({});
        }
        // revalidate 会立即返回旧批次仍在握手的记录。仅看新批次的 promise
        // 会让这些服务在界面上永久转圈，即使它们随后已经发现了工具。
        const followUp =
          handshakePending ||
          Object.values(reviewed).some((status) => status.status === "connecting");
        if (!followUp) activeBatches.delete(mcpPort);
        return projectMcpListResult(reviewed, tools, configuredMcpServers, followUp);
      };
      await Promise.race([registered.promise, finished]);
      activeBatches.set(mcpPort, read);
      if (deferPlugins && !failure) {
        // 后台完成插件发现时只能补入仍属于当前工作区、本批次的连接。复用现有租约，
        // 不对刚刚启动的用户服务二次 ping。注册仍经过同一个工作区准入层。
        void loadPlugins()
          .then(async (discovered) => {
            if (
              activeBatches.get(mcpPort) !== read ||
              settingsPorts.get(context.deps.mcpPort!)?.port !== mcpPort
            )
              return;
            initializedPluginSets.add(mcpPort);
            if (Object.keys(discovered).length === 0) return;
            configuredMcpServers = { ...discovered, ...configuredMcpServers };
            const trusted = resolveTrustedOfficialCuaServerNames(configuredMcpServers, discovered);
            await mcpPort.connectConfiguredServers(
              omitMcpServers(configuredMcpServers, untrustedProjectMcpServers, trusted),
              { workingDirectory, workspaceIdentity: params.workspace.workspaceIdentity },
            );
          })
          .catch(() => {
            // 插件准备失败不应清空已就绪的用户服务。下一次手动刷新会重新发现。
            if (activeBatches.get(mcpPort) !== read) return;
            initializedPluginSets.delete(mcpPort);
            context.logger?.warn("MCP settings plugin discovery failed", {
              event: "mcp.settings.plugin_discovery.failed",
            });
          })
          .finally(() => {
            preparingPlugins = false;
          });
      }
      return read();
    }
    const pendingAuthorizationSnapshot = await waitForOAuthAuthorizationSnapshot(
      mcpPort,
      connectPromise,
    );
    if (pendingAuthorizationSnapshot) {
      void connectPromise.catch((error) => {
        context.logger?.warn("MCP background authorization connection failed", {
          error: error instanceof Error ? error.message : String(error),
          event: "mcp.authorization.background.failed",
          workspaceKey: params.workspace.workspaceKey,
          workspacePath: params.workspace.workspacePath,
        });
      });
      return projectMcpListResult(await withReviews(pendingAuthorizationSnapshot.statuses));
    }

    await connectPromise;
  }
  const statuses = await listMcpServerStatuses(
    mcpPort,
    configuredMcpServers,
    untrustedProjectMcpServers,
  );
  return projectMcpListResult(await withReviews(statuses));
}

function projectMcpListResult(
  statuses: Record<string, McpServerStatus>,
  tools?: McpToolDescriptor[],
  configs?: Record<string, McpServerConfig>,
  pending = false,
): McodeMcpListResult {
  // 只从已经发现的目录读取；展开列表不启动进程，也不向渲染层转发输入 schema 和 _meta。
  const groups = Map.groupBy(tools ?? [], (tool) => tool.serverName);
  // runtime 的诊断码不属于 App 状态协议；即使值为 undefined，直接透传也会触发严格 schema 拒绝。
  // 三种返回路径共用投影，只移除这个内部字段，其余公开字段仍严格校验。
  return mcodeMcpListResultSchema.parse({
    ...(pending ? { pending: true } : {}),
    statuses: Object.fromEntries(
      Object.entries(statuses).map(([name, { errorCode: _errorCode, ...status }]) => {
        if (!tools) return [name, status];
        const scope = configs?.[name]?.source?.kind;
        const ready = status.status === "connected" && !status.authorization;
        const list = ready
          ? (groups.get(name) ?? []).map((tool) => {
              const description = tool.description?.trim().slice(0, 600);
              return {
                name: tool.toolName,
                ...(description ? { description } : {}),
                ...(tool.visibility && !tool.visibility.includes("model") ? { appOnly: true } : {}),
              };
            })
          : undefined;
        return [
          name,
          {
            ...status,
            ...(scope ? { scope } : {}),
            ...(list && list.length === status.toolCount ? { tools: list } : {}),
          },
        ];
      }),
    ),
  });
}

async function waitForOAuthAuthorizationSnapshot(
  mcpPort: McpPort,
  connectPromise: Promise<McpConnectionSnapshot>,
): Promise<McpConnectionSnapshot | undefined> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < MCP_OAUTH_AUTHORIZATION_STATUS_WAIT_MS) {
    const race = await Promise.race([
      connectPromise.then(
        (snapshot) => ({ kind: "completed" as const, snapshot }),
        (error: unknown) => ({ kind: "failed" as const, error }),
      ),
      delay(MCP_OAUTH_AUTHORIZATION_STATUS_POLL_MS).then(() => ({ kind: "poll" as const })),
    ]);

    if (race.kind === "completed") {
      return undefined;
    }
    if (race.kind === "failed") {
      throw race.error;
    }

    const statuses = await mcpPort.status();
    if (hasPendingOAuthAuthorization(statuses)) {
      return {
        statuses,
        tools: await mcpPort.listTools(),
      };
    }
  }

  return undefined;
}

function hasPendingOAuthAuthorization(statuses: Record<string, McpServerStatus>): boolean {
  return Object.values(statuses).some((status) => Boolean(status.authorization?.authorizationUrl));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const settingsPorts = new WeakMap<
  McpPort,
  { workspaceKey: string; port: McpPort; controller: AbortController; ready: Promise<void> }
>();
async function settingsPort(
  raw: McpPort,
  workspaceKey: string,
  authority: ReturnType<typeof createWorkspaceMcpTrust>,
): Promise<McpPort> {
  const previous = settingsPorts.get(raw);
  if (previous?.workspaceKey === workspaceKey) {
    await previous.ready;
    return previous.port;
  }
  // 旧 OAuth 可在切换后才完成；先使旧 gate 失效，禁止它继续向共享 lease 写入连接。
  previous?.controller.abort();
  const controller = new AbortController();
  const port = authority.guard(raw, controller.signal);
  // 清理只串行等待前次清理，不等待 OAuth；并发切换不能迟到断开新 workspace 的连接。
  const ready = (previous?.ready ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      for (const name of Object.keys(await raw.status())) {
        if (controller.signal.aborted) return;
        await raw.disconnectServer(name);
      }
    });
  settingsPorts.set(raw, { workspaceKey, port, controller, ready });
  try {
    await ready;
  } catch (error) {
    // 清理失败不缓存永久 rejected 的 gate；只撤销自己，不能删除已接管的新目标。
    controller.abort();
    if (settingsPorts.get(raw)?.port === port) settingsPorts.delete(raw);
    throw error;
  }
  return port;
}

export async function setWorkspaceMcpTrust(
  context: McodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<McodeWorkspaceMcpTrustResult> {
  const params = parseParams(mcodeWorkspaceMcpTrustParamsSchema, rawParams);
  try {
    await createWorkspaceMcpTrust({
      workingDirectory: params.workspace.workspacePath,
      workspaceIdentity: params.workspace.workspaceIdentity,
      env: context.deps.env,
    }).decide(params.serverName, params.declarationDigest, params.trusted);
    // 与 Hooks 一样按 workspace 通知活跃会话；不能把已落盘的决定误报为授权失败。
    const refreshes = await Promise.allSettled(
      [...context.sessions.values()]
        .filter((record) => record.workspace.workspaceKey === params.workspace.workspaceKey)
        .map((record) => record.app.reloadWorkspaceMcpTrust?.()),
    );
    if (refreshes.some((result) => result.status === "rejected")) {
      context.logger?.warn("MCP trust admission refresh failed", {
        event: "mcp.trust.admission.refresh.failed",
        workspaceKey: params.workspace.workspaceKey,
      });
    }
    return { accepted: true };
  } catch (error) {
    return {
      accepted: false,
      reasonCode:
        error instanceof Error && error.message === "workspace_mcp_declaration_changed"
          ? "workspace_mcp_declaration_changed"
          : "workspace_mcp_trust_unavailable",
    };
  }
}
