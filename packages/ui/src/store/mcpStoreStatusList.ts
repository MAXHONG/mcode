import type { McpServerStatus, McodeMcpServer, McodeMcpServerStatusSnapshot } from "@mcode/shared";

type MappedMcpServerStatus = {
  authorization?: McodeMcpServerStatusSnapshot["authorization"];
  error?: string;
  failureKind?: McodeMcpServerStatusSnapshot["failureKind"];
  serverRequestId?: string;
  status: McpServerStatus;
};

function mapRuntimeStatusToUi(snapshot: McodeMcpServerStatusSnapshot): MappedMcpServerStatus {
  switch (snapshot.status) {
    case "connected":
    case "connecting":
      return {
        authorization: snapshot.authorization,
        status: snapshot.status,
      };
    case "disconnected":
      return {
        authorization: snapshot.authorization,
        status: snapshot.status,
        error: snapshot.error,
        failureKind: snapshot.failureKind,
        serverRequestId: snapshot.serverRequestId,
      };
    case "failed":
      return {
        status: "error",
        error: snapshot.error,
        failureKind: snapshot.failureKind ?? "connection_failed",
        serverRequestId: snapshot.serverRequestId,
      };
    case "disabled":
      return { status: "unknown", error: snapshot.error };
    case "untrusted":
      // 未授权是明确状态，不能降为状态未知或提示用户重启 Agent。
      return { status: "untrusted" };
  }
}

export function mergeMcpServerStatusSnapshots(
  servers: McodeMcpServer[],
  statuses: Record<string, McodeMcpServerStatusSnapshot>,
  options: { markMissingConnectingAsError?: boolean } = {},
): McodeMcpServer[] {
  const markMissingConnectingAsError = options.markMissingConnectingAsError ?? true;
  return servers.map((server) => {
    if (server.source !== "zcodeagentmcp") {
      return server;
    }
    const snapshot = statuses[server.name];
    // 同名配置只允许实际生效的一行展示工具。停用也立即收起旧结果。
    if (!server.enabled || (snapshot?.scope && server.scope !== snapshot.scope)) {
      return {
        ...server,
        status: "unknown",
        tools: undefined,
        toolCount: undefined,
        error: undefined,
        authorization: undefined,
        failureKind: undefined,
        workspaceTrust: server.scope === "workspace" ? snapshot?.workspaceTrust : undefined,
      };
    }
    if (!snapshot) {
      if (markMissingConnectingAsError && server.enabled && server.status === "connecting") {
        return {
          ...server,
          // mcp/list 正常返回但缺少当前行时，继续保留 connecting 会让设置页无限转圈。
          status: "error",
          failureKind: "status_unavailable",
          tools: undefined,
          toolCount: undefined,
        };
      }
      return server;
    }
    const mapped = mapRuntimeStatusToUi(snapshot);
    return {
      ...server,
      status: mapped.status,
      authorization: mapped.authorization,
      error: mapped.error,
      failureKind: mapped.failureKind,
      serverRequestId: mapped.serverRequestId,
      toolCount: snapshot.toolCount,
      tools: mapped.status === "connected" ? snapshot.tools : undefined,
      workspaceTrust: server.scope === "workspace" ? snapshot.workspaceTrust : undefined,
      changed: false,
      lastConnected:
        mapped.status === "connected" ? new Date(snapshot.updatedAt) : server.lastConnected,
    };
  });
}
