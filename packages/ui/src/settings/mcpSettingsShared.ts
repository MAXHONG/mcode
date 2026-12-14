import type { McpServerConfig, McodeMcpServer } from "@mcode/shared";

export const MCP_SECTIONS = ["zcodeagentmcp"] as const;

export type ServerScope = (typeof MCP_SECTIONS)[number];

export const SOURCE_META: Record<
  ServerScope,
  { label: string; section: string; badgeClass: string }
> = {
  zcodeagentmcp: {
    label: "Mcode Agent",
    section: "Mcode Agent",
    badgeClass: "bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-400",
  },
};
export type ConfigStorageLevel = "user" | "workspace";
export type McpEditorMode = "form" | "json";

export interface FormState {
  name: string;
  scope: ServerScope;
  storageLevel: ConfigStorageLevel;
  type: "stdio" | "http" | "sse" | "streamableHttp";
  command: string;
  args: string;
  cwd?: string;
  alwaysLoad?: boolean;
  env: string;
  url: string;
  headers: string;
  timeoutMs: string;
  oauth?: string;
  protocolVersion: string;
  // 空串 = 未设置（等价 session，每个会话独立进程）；"workspace" = 同项目会话共用进程。
  isolation: "" | "workspace";
}

export const EMPTY_FORM: FormState = {
  name: "",
  scope: "zcodeagentmcp",
  storageLevel: "user",
  type: "stdio",
  command: "",
  args: "",
  env: "",
  url: "",
  headers: "",
  timeoutMs: "",
  oauth: "",
  protocolVersion: "",
  isolation: "",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// 原来的 join + 空白切分会破坏 Program Files 路径、空串和嵌套引号。
// 简单命令保留原有写法，复杂参数用 JSON 数组无损往返，不交给 shell 解释。
function formatArguments(args: unknown): string {
  if (args === undefined) return "";
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
    throw new McpJsonDraftError("invalidServerConfig");
  }
  return args.some((arg: string) => !arg || /[\s"']/.test(arg) || arg.startsWith("["))
    ? JSON.stringify(args)
    : args.join(" ");
}

export function parseMcpArguments(input: string): string[] {
  const text = input.trim();
  if (text.startsWith("[")) {
    const args: unknown = JSON.parse(text);
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
      throw new McpJsonDraftError("invalidServerConfig");
    }
    return args;
  }
  const args: string[] = [];
  let quote = "";
  let value = "";
  let started = false;
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = "";
      else value += char;
    } else if (/\s/.test(char)) {
      if (started) args.push(value);
      value = "";
      started = false;
    } else {
      // 反斜杠在 Windows 路径中是目录分隔符。文件名内部的单引号也按字面保留。
      if (char === '"' || (char === "'" && !started)) quote = char;
      else value += char;
      started = true;
    }
  }
  if (quote) throw new McpJsonDraftError("invalidServerConfig");
  if (started) args.push(value);
  return args;
}

function preservedFields(config: McpServerConfig) {
  return {
    ...(typeof config.cwd === "string" ? { cwd: config.cwd } : {}),
    ...(typeof config.alwaysLoad === "boolean" ? { alwaysLoad: config.alwaysLoad } : {}),
  };
}

export function serverToForm(server: McodeMcpServer): FormState {
  const cfg = server.config;
  let type: FormState["type"];
  if (cfg.type === "sse") {
    type = "sse";
  } else if (cfg.type === "streamableHttp") {
    type = "streamableHttp";
  } else if (cfg.command) {
    type = "stdio";
  } else {
    type = "http";
  }
  return {
    name: server.name,
    scope: "zcodeagentmcp",
    storageLevel: server.scope === "workspace" ? "workspace" : "user",
    type,
    command: cfg.command ?? "",
    args: formatArguments(cfg.args),
    ...preservedFields(cfg),
    env: JSON.stringify(cfg.env ?? cfg.environment, null, 2) ?? "",
    url: cfg.url ?? "",
    headers: JSON.stringify(cfg.headers ?? cfg.http_headers, null, 2) ?? "",
    timeoutMs: typeof cfg.timeoutMs === "number" ? String(cfg.timeoutMs) : "",
    oauth: isRecord(cfg.oauth) ? JSON.stringify(cfg.oauth, null, 2) : "",
    // 非法枚举值归一为未设置（等价 auto），与 shared DTO 的 isMcpProtocolVersion
    // 静默丢弃行为对齐；否则 config 里的手滑值会让协议版本下拉显示空白。
    protocolVersion: isMcpProtocolVersion(cfg.protocolVersion) ? cfg.protocolVersion : "",
    // 修复原因：FormState 曾没有 isolation，编辑保存会把手写的 isolation="workspace" 丢掉。
    // 只认 "workspace"；"session" 与非法值都归一为未设置（等价默认 session）。
    isolation: cfg.isolation === "workspace" ? "workspace" : "",
  };
}

export function formToConfig(form: FormState): McpServerConfig {
  const timeoutMs = parseTimeoutMs(form.timeoutMs);
  if (form.type === "stdio") {
    let env: Record<string, string> | undefined;
    if (form.env.trim()) {
      try {
        env = JSON.parse(form.env) as Record<string, string>;
      } catch {
        // ignore invalid json until save validation
      }
    }

    return {
      type: "stdio",
      command: form.command,
      args: parseMcpArguments(form.args),
      ...(form.cwd !== undefined ? { cwd: form.cwd } : {}),
      ...(form.alwaysLoad !== undefined ? { alwaysLoad: form.alwaysLoad } : {}),
      env,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(form.protocolVersion
        ? { protocolVersion: form.protocolVersion as McpServerConfig["protocolVersion"] }
        : {}),
      ...(form.isolation ? { isolation: form.isolation } : {}),
    };
  }

  let headers: Record<string, string> | undefined;
  if (form.headers.trim()) {
    try {
      headers = JSON.parse(form.headers) as Record<string, string>;
    } catch {
      // ignore invalid json until save validation
    }
  }

  let oauth: McpServerConfig["oauth"] | undefined;
  if (form.oauth?.trim()) {
    try {
      oauth = JSON.parse(form.oauth) as McpServerConfig["oauth"];
    } catch {
      // ignore invalid json until save validation
    }
  }

  return {
    type: form.type,
    url: form.url,
    ...(form.alwaysLoad !== undefined ? { alwaysLoad: form.alwaysLoad } : {}),
    headers,
    ...(oauth !== undefined ? { oauth } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(form.protocolVersion
      ? { protocolVersion: form.protocolVersion as McpServerConfig["protocolVersion"] }
      : {}),
    ...(form.isolation ? { isolation: form.isolation } : {}),
  };
}

function parseTimeoutMs(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

export function formToJsonDraft(form: FormState): string {
  const fallbackName = form.name.trim() || "my-mcp-server";
  return JSON.stringify({ [fallbackName]: formToConfig(form) }, null, 2);
}

/** JSON 模式下草稿结构不合法的原因；UI 层按 reason 选文案。 */
export type McpJsonDraftErrorReason =
  | "multipleServers"
  | "invalidServerConfig"
  | "missingServerName";

/**
 * Bug 原因：这几处原来抛中文 Error，McpServerForm 把 `error.message` 原样显示在 JSON 编辑框下，
 * 英文等界面也看到中文。现在只带结构化原因，文案在表单里按当前 locale 翻译。
 */
export class McpJsonDraftError extends Error {
  readonly reason: McpJsonDraftErrorReason;

  constructor(reason: McpJsonDraftErrorReason) {
    super(`mcp-json-draft:${reason}`);
    this.name = "McpJsonDraftError";
    this.reason = reason;
  }
}

export function jsonDraftToForm(jsonText: string, fallback: FormState): FormState {
  const parsed = JSON.parse(jsonText) as unknown;

  let serverName = fallback.name.trim();
  let serverConfig: unknown = parsed;

  if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
    const entries = Object.entries(parsed.mcpServers).filter(([, value]) => isRecord(value));
    if (entries.length !== 1) {
      throw new McpJsonDraftError("multipleServers");
    }
    const [singleName, singleConfig] = entries[0]!;
    serverName = singleName;
    serverConfig = singleConfig;
  } else if (isRecord(parsed)) {
    const entries = Object.entries(parsed).filter(([, value]) => isRecord(value));
    if (
      entries.length === 1 &&
      !("type" in parsed) &&
      !("command" in parsed) &&
      !("url" in parsed)
    ) {
      const [singleName, singleConfig] = entries[0]!;
      serverName = singleName;
      serverConfig = singleConfig;
    }
  }

  if (!isRecord(serverConfig)) {
    throw new McpJsonDraftError("invalidServerConfig");
  }

  if (!serverName) {
    throw new McpJsonDraftError("missingServerName");
  }

  const normalizedConfig = serverConfig as McpServerConfig;
  let normalizedType: FormState["type"];
  if (normalizedConfig.type === "sse") {
    normalizedType = "sse";
  } else if (normalizedConfig.type === "streamableHttp") {
    normalizedType = "streamableHttp";
  } else if (normalizedConfig.command) {
    normalizedType = "stdio";
  } else {
    normalizedType = "http";
  }

  return {
    name: serverName,
    scope: fallback.scope,
    storageLevel: fallback.storageLevel,
    type: normalizedType,
    command: normalizedConfig.command ?? "",
    args: formatArguments(normalizedConfig.args),
    ...preservedFields(normalizedConfig),
    env: JSON.stringify(normalizedConfig.env ?? normalizedConfig.environment, null, 2) ?? "",
    url: normalizedConfig.url ?? "",
    headers:
      JSON.stringify(normalizedConfig.headers ?? normalizedConfig.http_headers, null, 2) ?? "",
    // JSON 模式会先转成 FormState 再保存；这里必须保留 timeoutMs，
    // 否则用户粘贴的 MCP tool 超时配置会被表单保存链路吞掉。
    timeoutMs:
      typeof normalizedConfig.timeoutMs === "number" ? String(normalizedConfig.timeoutMs) : "",
    // JSON 模式没有 OAuth 表单控件，但保存仍会走 FormState；
    // 需要隐藏保留 oauth，避免 Notion 等授权型 MCP 被保存成裸连配置。
    oauth: isRecord(normalizedConfig.oauth) ? JSON.stringify(normalizedConfig.oauth, null, 2) : "",
    // 手工配置的 protocolVersion 兼容开关也必须保留，否则 UI 编辑保存后
    // 会被表单链路吞掉，非标 legacy server 的兼容配置被静默还原成 auto。
    // 非法枚举值同样归一为未设置，不把可立即发现的配置错误留给连接阶段。
    protocolVersion: isMcpProtocolVersion(normalizedConfig.protocolVersion)
      ? normalizedConfig.protocolVersion
      : "",
    // JSON 模式同样先转 FormState 再保存；不保留 isolation 会让粘贴的共用进程配置被静默还原。
    isolation: normalizedConfig.isolation === "workspace" ? "workspace" : "",
  };
}

// 与 shared 层 convertToMcodeAgentMcpServer 的 isMcpProtocolVersion 守卫保持同一语义：
// 非法枚举值在 UI 读取侧就归一为未设置（等价 auto），不留给连接阶段。
function isMcpProtocolVersion(value: unknown): value is "legacy" | "auto" | "2026-07-28" {
  return value === "legacy" || value === "auto" || value === "2026-07-28";
}
