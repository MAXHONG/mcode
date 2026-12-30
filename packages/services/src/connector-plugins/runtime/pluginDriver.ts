import { z } from "zod";
import type {
  ConnectorContext,
  ConnectorDriver,
  ConnectorPrompter,
  ConnectorSession,
  ConnectorSessionContext,
  ConnectorSignInRequest,
  ConnectorSignInResult,
} from "#src/connectors/driver.js";
import type { PluginConnectorLaunch } from "../ports.js";
import { AccountProcess } from "./accountProcess.js";
import type { ConnectorProcesses } from "./connectorProcesses.js";
import { createHostMethods } from "./hostMethods.js";
import { grantStatesSchema } from "./messageSchemas.js";
import { createPluginDocuments } from "./pluginDocuments.js";
import { createPluginMessages } from "./pluginMessages.js";
import { promptRequests } from "./promptMethods.js";
import { secretsSchema } from "./secretLeases.js";
import { errorDataSchema, MethodMissingError, readWireError } from "./wireErrors.js";
import { line, text } from "./wireText.js";

const MAX_IDENTITY_KEY_CHARS = 1_000;
const MAX_NAME_CHARS = 200;
const MAX_NOTE_CHARS = 1_000;

const name = line(MAX_NAME_CHARS)
  .nullable()
  .transform((value) => value || null);

const signInResult = z.object({
  identity: z.object({
    key: z.string().min(1).max(MAX_IDENTITY_KEY_CHARS).nullable(),
    name,
    organization: name,
  }),
  grants: grantStatesSchema,
  secrets: secretsSchema,
  note: text(MAX_NOTE_CHARS)
    .nullable()
    .transform((note) => note?.trim() || null),
  issue: errorDataSchema.optional(),
  // 只收“核对不了”。是不是同一个人由核心按 identity.key 判断，插件说不用提醒不算数。
  unverified: z
    .boolean()
    .optional()
    .transform((unverified) => unverified || undefined),
});

const revokeResult = z.object({ revoked: z.boolean() });

/** 把插件里的程序包成和内置驱动一样的 ConnectorDriver，核心不需要知道区别。 */
export function createPluginDriver(
  { descriptor }: PluginConnectorLaunch,
  processes: ConnectorProcesses,
): ConnectorDriver {
  const { documents, messages } = descriptor.capabilities;
  return {
    descriptor: {
      ...descriptor,
      // 这一版协议里没有向机器人提问的方法，声明了也用不了。
      capabilities: { documents, messages: messages && { ...messages, agents: false } },
    },
    signIn: (request, prompter, context) => signIn(processes, request, prompter, context),
    open(context: ConnectorSessionContext): ConnectorSession {
      const account = new AccountProcess(processes, context);
      return {
        documents: documents && createPluginDocuments(account, documents),
        ...(messages ? { messages: createPluginMessages(account, messages) } : {}),
        async revoke() {
          const { signal } = context;
          try {
            return (await account.call("revoke", {}, revokeResult, { signal })).revoked;
          } catch (error) {
            if (error instanceof MethodMissingError) return false;
            throw error;
          }
        },
        close: () => account.close(),
      };
    },
  };
}

/** 每次登录一个临时进程。返回之前等它退出：核心接着要把私有目录改名。 */
async function signIn(
  processes: ConnectorProcesses,
  { grants, current }: ConnectorSignInRequest,
  prompter: ConnectorPrompter,
  context: ConnectorContext,
): Promise<ConnectorSignInResult> {
  const { signal } = context;
  let active: ConnectorPrompter | null = null;
  const process = await processes.startForSignIn({
    context,
    createMethods: () =>
      createHostMethods({ logger: context.logger, requests: promptRequests(() => active) }),
  });
  try {
    active = prompter;
    const params = { grants: [...grants], current };
    const { issue, ...result } = await process.request("signIn", params, signInResult, { signal });
    return issue
      ? { ...result, issue: readWireError({ data: issue }, context.now()).toIssue() }
      : result;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    active = null;
    await process.close();
  }
}
