import { readFile, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { CONNECTOR_PROTOCOL_VERSION } from "@mcode/shared/connector-protocol";
import type {
  ConnectorFeature,
  ConnectorManifest,
  ConnectorManifestDescriptor,
} from "../contract.js";
import { isFields } from "../runtime/peer.js";
import { t } from "./language.js";
import { CheckFailure, requireNoIssues } from "./report.js";
import {
  anything,
  findIssues,
  flag,
  integer,
  list,
  matching,
  nullable,
  oneOf,
  optional,
  record,
  type Shape,
} from "./shape.js";

/** 和 Mcode 找清单的顺序相同，第一个存在的生效。 */
const MANIFEST_PATHS = [".zcode-plugin", ".claude-plugin", ".codex-plugin"].map((folder) =>
  join(folder, "plugin.json"),
);
const MAX_CONNECTORS = 8;
const MAX_PROGRAM_BYTES = 20 * 1024 * 1024;

export interface PluginUnderTest {
  root: string;
  name: string;
  version: string;
  connectors: ConnectorManifest[];
}

/** 控制符和双向控制符能让一段话显示成另一个意思。 */
const DECEPTIVE = /[\p{Cc}\p{Bidi_Control}]/u;

const line =
  (max: number): Shape =>
  (value, path, issues) => {
    matching(/\S/u, "不能为空", "must not be empty")(value, path, issues);
    if (typeof value !== "string") return;
    if (value.trim().length > max)
      issues.push(
        `${path}: ${t(`有 ${value.trim().length} 个字，最多 ${max} 个`, `is ${value.trim().length} characters long, the limit is ${max}`)}`,
      );
    if (DECEPTIVE.test(value.trim()))
      issues.push(`${path}: ${t("不能有换行和控制字符", "no line breaks or control characters")}`);
  };
const bilingual = (max: number) =>
  record({ "zh-CN": line(max), "en-US": line(max) }, { strict: true });

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const DOMAIN = `(?:${LABEL}\\.)+${LABEL}`;
const HOST = new RegExp(
  `^(?:\\*|localhost(?::\\d{1,5})?|(?:\\*\\.)?${DOMAIN}(?::\\d{1,5})?)$`,
  "iu",
);
const LOGIN_HOST = new RegExp(`^(?:${LABEL}\\.)+(?!\\d+$)${LABEL}$`, "iu");
const PUBLIC_SUFFIX = /^(?:ac|co|com|edu|go|gov|ne|net|or|org)\.[a-z]{2}$/iu;

const loginHost: Shape = (value, path, issues) => {
  matching(LOGIN_HOST, "要写完整域名，例如 login.example.com", "must be a full domain name")(
    value,
    path,
    issues,
  );
  if (typeof value === "string" && PUBLIC_SUFFIX.test(value))
    issues.push(`${path}: ${t("不能只写公共后缀", "must not be a public suffix")}`);
};

const features = ["documents", "messages", "send"] as const satisfies readonly ConnectorFeature[];

const descriptorFields = record(
  {
    title: bilingual(60),
    capabilities: record(
      {
        documents: optional(
          nullable(
            record(
              {
                listing: oneOf("complete", "search"),
                changes: oneOf("poll", "push"),
                search: optional(oneOf(true)),
              },
              { strict: true },
            ),
          ),
        ),
        messages: optional(
          nullable(
            record(
              {
                receive: oneOf("poll", "push"),
                pollSeconds: record(
                  { active: integer(10, 3_600), idle: integer(60, 86_400) },
                  { strict: true },
                ),
                send: nullable(record({ notice: bilingual(300) }, { strict: true })),
                agents: optional(oneOf(false)),
              },
              { strict: true },
            ),
          ),
        ),
      },
      { strict: true },
    ),
    identity: oneOf("user", "bot", "app"),
    approval: bilingual(300),
    limits: bilingual(300),
    notices: list(bilingual(300), { max: 10 }),
    grants: list(
      record(
        {
          id: matching(
            /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/u,
            "只能用字母、数字和 . _ : / -",
            "use letters, digits and . _ : / -",
          ),
          title: bilingual(60),
          description: bilingual(300),
          feature: oneOf(...features),
          required: flag,
        },
        { strict: true },
      ),
      { min: 1, max: 20 },
    ),
    loginHosts: list(loginHost, { max: 20 }),
    syncIntervalMinutes: optional(integer(5, 1_440)),
    // Mcode 自己决定这三项，写了也不采用。
    id: anything,
    icon: anything,
    verified: anything,
  },
  { strict: true },
);

/** 能力和授权必须一一对得上：授权列表就是给用户看的“能做什么”。 */
const descriptor: Shape = (value, path, issues) => {
  const before = issues.length;
  descriptorFields(value, path, issues);
  if (issues.length > before) return;
  const { capabilities, grants } = value as ConnectorManifestDescriptor;
  const supported: Record<ConnectorFeature, boolean> = {
    documents: Boolean(capabilities.documents),
    messages: Boolean(capabilities.messages),
    send: Boolean(capabilities.messages?.send),
  };
  for (const feature of features) {
    if (supported[feature] === grants.some((grant) => grant.feature === feature)) continue;
    issues.push(
      supported[feature]
        ? `${path}.grants: ${t(`声明了能力，但没有 feature 为 "${feature}" 的授权`, `no grant has feature "${feature}"`)}`
        : `${path}.capabilities: ${t(`有 feature 为 "${feature}" 的授权，但没有声明这项能力`, `a grant uses feature "${feature}" but the capability is not declared`)}`,
    );
  }
  if (new Set(grants.map(({ id }) => id)).size < grants.length)
    issues.push(`${path}.grants: ${t("有重复的 id", "duplicate id")}`);
  const seconds = capabilities.messages?.pollSeconds;
  if (seconds && seconds.idle < seconds.active)
    issues.push(
      `${path}.capabilities.messages.pollSeconds: ${t("idle 不能比 active 短", "idle must not be shorter than active")}`,
    );
};

const connector = record(
  {
    id: matching(
      /^[a-z0-9][a-z0-9._-]{0,63}$/u,
      "只能用小写字母、数字和 . _ -",
      "use lowercase letters, digits and . _ -",
    ),
    engines: record(
      { connector: matching(/^\^?\d{1,6}\.\d{1,6}\.\d{1,6}$/u, "要写成 ^1.0.0", "must be ^x.y.z") },
      { strict: true },
    ),
    main: matching(
      /^(?!(?:.*\/)?\.\.\/)(?:[\w@.-]+\/)*[\w@.-]+\.mjs$/u,
      "应为插件目录里的 .mjs 相对路径",
      "must be a relative path to an .mjs file in the plugin",
    ),
    hosts: list(
      matching(HOST, '应为 "*" 或域名', 'must be "*" or a domain name such as api.example.com'),
      { min: 1, max: 32 },
    ),
    descriptor,
  },
  { strict: true },
);

/** 读 plugin.json 并按 Mcode 的规则核对，不运行任何程序。 */
export async function readPlugin(directory: string): Promise<PluginUnderTest> {
  const root = await realpath(directory).catch(() => {
    throw new CheckFailure([t(`找不到目录 ${directory}`, `no such directory: ${directory}`)]);
  });
  const manifest = await readManifest(root);
  requireNoIssues(
    findIssues(
      record({
        name: matching(
          /^[a-z0-9][a-z0-9._-]{0,127}$/u,
          "只能用小写字母、数字和 . _ -",
          "invalid name",
        ),
        connectors: list(anything, { min: 1, max: MAX_CONNECTORS }),
      }),
      manifest,
      "plugin.json",
    ),
  );
  const { name, version, connectors } = manifest as {
    name: string;
    version?: unknown;
    connectors: unknown[];
  };
  // 先看版本：给别的版本写的说明，格式可能本来就不一样。
  for (const [index, item] of connectors.entries()) requireCompatible(item, index);
  requireNoIssues(
    connectors.flatMap((item, index) => findIssues(connector, item, `connectors[${index}]`)),
  );
  const declared = connectors as ConnectorManifest[];
  if (new Set(declared.map(({ id }) => id)).size < declared.length)
    throw new CheckFailure([`connectors: ${t("有重复的 id", "duplicate id")}`]);
  for (const { main } of declared) await requireProgram(root, main);
  return {
    root,
    name,
    version: typeof version === "string" ? version : "0.0.0",
    connectors: declared,
  };
}

async function readManifest(root: string): Promise<Record<string, unknown>> {
  for (const path of MANIFEST_PATHS) {
    const source = await readFile(join(root, path), "utf8").catch(() => null);
    if (source === null) continue;
    try {
      const value: unknown = JSON.parse(source);
      if (isFields(value)) return value;
    } catch (error) {
      throw new CheckFailure([`${path}: ${(error as Error).message}`]);
    }
    throw new CheckFailure([`${path}: ${t("应为对象", "expected an object")}`]);
  }
  throw new CheckFailure([t(`没有 ${MANIFEST_PATHS[0]}`, `${MANIFEST_PATHS[0]} does not exist`)]);
}

function requireCompatible(item: unknown, index: number): void {
  const engines = isFields(item) && isFields(item.engines) ? item.engines.connector : undefined;
  const wanted = typeof engines === "string" ? /^\^?([\d.]+)$/u.exec(engines)?.[1] : undefined;
  if (wanted !== undefined && wanted !== `${CONNECTOR_PROTOCOL_VERSION}.0.0`)
    throw new CheckFailure([
      `connectors[${index}].engines.connector: ${t(
        `要写成 ^${CONNECTOR_PROTOCOL_VERSION}.0.0，这个检查命令只支持这个协议版本`,
        `must be ^${CONNECTOR_PROTOCOL_VERSION}.0.0, the only protocol version this command supports`,
      )}`,
    ]);
}

async function requireProgram(root: string, main: string): Promise<void> {
  const entry = await realpath(join(root, main)).catch(() => null);
  if (!entry) throw new CheckFailure([t(`找不到程序 ${main}`, `program not found: ${main}`)]);
  if (relative(root, entry).startsWith(`..${sep}`))
    throw new CheckFailure([t(`${main} 指向插件目录外面`, `${main} points outside the plugin`)]);
  if ((await stat(entry)).size > MAX_PROGRAM_BYTES)
    throw new CheckFailure([t(`${main} 超过 20 MB`, `${main} is larger than 20 MB`)]);
}
