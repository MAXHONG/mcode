import {
  compareSemverVersions,
  CONNECTOR_PROTOCOL_VERSION,
  type ConnectorDescriptor,
  type ConnectorText,
} from "@mcode/shared";
import { firstManifestIssue, isExtensionEngineCompatible } from "@mcode/shared/extension-host";
import { z } from "zod";
import { descriptorSchema, hostSchema, toDescriptor } from "./descriptorSchema.js";
import { reasons } from "./reasons.js";

const MAX_CONNECTORS = 8;
const MAX_HOSTS = 32;
/** 账号表和界面接口里连接器 id 的上限。 */
const MAX_ID_CHARS = 200;
const PROTOCOL = `${CONNECTOR_PROTOCOL_VERSION}.0.0`;
const ENGINE_RANGE = /^\^?\d{1,6}\.\d{1,6}\.\d{1,6}$/u;
const LOCAL_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

export interface UsableDeclaration {
  state: "ok";
  id: string;
  descriptor: ConnectorDescriptor;
  /** 相对插件目录的路径，还没有核对文件。 */
  main: string;
  /** 会连接的网址，加上登录页的域名。 */
  hosts: string[];
}

export interface UnusableDeclaration {
  state: "incompatible" | "invalid";
  id: string;
  reason: ConnectorText;
}

export type ConnectorDeclaration = UsableDeclaration | UnusableDeclaration;

const engineSchema = z.object({ engines: z.object({ connector: z.string() }) });

const connectorSchema = z.strictObject({
  id: z.string().regex(LOCAL_ID, "use lowercase letters, digits, '.', '_' or '-'"),
  engines: z.strictObject({ connector: z.string() }),
  main: z
    .string()
    .max(200)
    .regex(/^(?:[\w@.-]+\/)*[\w@.-]+\.mjs$/u, "must be a relative path to an .mjs file")
    .refine((path) => !path.split("/").includes(".."), "must stay inside the plugin"),
  hosts: z.array(hostSchema).min(1).max(MAX_HOSTS),
  descriptor: descriptorSchema,
});

/** 读 plugin.json 顶层的 connectors。一个不合格不影响其他的；没有声明时返回空。 */
export function readDeclarations(pluginId: string, manifest: unknown): ConnectorDeclaration[] {
  const declared = z.object({ connectors: z.unknown() }).safeParse(manifest).data?.connectors;
  if (declared === undefined) return [];
  if (!Array.isArray(declared) || declared.length > MAX_CONNECTORS)
    return [
      {
        state: "invalid",
        id: `${pluginId}/#`,
        reason: reasons.badDeclaration("connectors", `must be a list of up to ${MAX_CONNECTORS}`),
      },
    ];
  const seen = new Set<string>();
  return declared.map((item: unknown, index) => {
    const declaration = readConnector(pluginId, item, index);
    if (!seen.has(declaration.id)) {
      seen.add(declaration.id);
      return declaration;
    }
    return {
      state: "invalid",
      id: placeholderId(pluginId, index),
      reason: reasons.badDeclaration(`connectors[${index}].id`, "duplicate id"),
    };
  });
}

function readConnector(pluginId: string, item: unknown, index: number): ConnectorDeclaration {
  const root = `connectors[${index}]`;
  const localId = z.object({ id: z.string().regex(LOCAL_ID) }).safeParse(item).data?.id;
  const id = localId ? `${pluginId}/${localId}` : placeholderId(pluginId, index);
  const unusable = (
    state: UnusableDeclaration["state"],
    reason: ConnectorText,
  ): UnusableDeclaration => ({ state, id, reason });

  // 先看版本：给别的版本写的说明，格式可能本来就不一样。
  const range = engineSchema.safeParse(item).data?.engines.connector;
  if (range === undefined || !ENGINE_RANGE.test(range))
    return unusable(
      "invalid",
      reasons.badDeclaration(`${root}.engines.connector`, "must be ^x.y.z or x.y.z"),
    );
  if (!isExtensionEngineCompatible(range, PROTOCOL)) {
    const newer = compareSemverVersions(range.replace("^", ""), PROTOCOL) === 1;
    return unusable(
      "incompatible",
      newer ? reasons.needsNewerMcode(range) : reasons.madeForOlderMcode(range),
    );
  }

  const parsed = connectorSchema.safeParse(item);
  if (!parsed.success) {
    const issue = firstManifestIssue(parsed.error, root);
    return unusable("invalid", reasons.badDeclaration(issue.path, issue.reason));
  }
  if (id.length > MAX_ID_CHARS)
    return unusable("invalid", reasons.badDeclaration(`${root}.id`, "too long"));
  const { main, hosts, descriptor } = parsed.data;
  return {
    state: "ok",
    id,
    descriptor: toDescriptor(id, descriptor),
    main,
    hosts: [...new Set([...hosts, ...descriptor.loginHosts])],
  };
}

/** id 用不了时也要在界面上说明是第几个；“#”不会出现在正常的 id 里。 */
function placeholderId(pluginId: string, index: number): string {
  return `${pluginId}/#${index + 1}`;
}
