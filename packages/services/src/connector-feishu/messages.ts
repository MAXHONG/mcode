import { ConnectorError } from "@mcode/shared";
import type { ConnectorSessionContext } from "#src/connectors/driver.js";
import type {
  ConnectorMessages,
  RemoteHistoryInput,
  RemoteMessage,
  RemoteMessageNow,
  RemoteMessageRef,
} from "#src/connectors/messages.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { createChatDirectory, type ChatDirectory } from "./chatDirectory.js";
import { listConversations } from "./conversationList.js";
import { createMessageApi, type MessageApi } from "./messageApi.js";
import {
  createMessageAssembler,
  type LocatedMessage,
  type MessageAssembler,
} from "./messageAssembly.js";
import { isItemFailure } from "./messageErrors.js";
import { createMessagePoll } from "./messagePoll.js";
import type { MessageRecord } from "./messageRecord.js";
import type { PeopleNames } from "./people.js";
import { missingScopes, type GrantId } from "./scopes.js";
import { sendMessage } from "./sendMessage.js";
import { createUndocumentedRoutes } from "./undocumentedRoutes.js";

/** 一个账号的消息能力。平台没有给个人用的推送，只能定时查。 */
export function createMessages(
  context: ConnectorSessionContext,
  api: FeishuApi,
  people: PeopleNames,
  scopeOf: (signal: AbortSignal, priority: CallScope["priority"]) => CallScope,
): ConnectorMessages {
  const now = () => context.now();
  const { logger } = context;
  const undocumented = createUndocumentedRoutes(context);
  const messages = createMessageApi(api, undocumented);
  const chats = createChatDirectory(api, now);
  const assembler = createMessageAssembler({ api, messages, people, chats, now });
  const poll = createMessagePoll({ messages, assembler, chats, logger, now });
  const reading = { messages, assembler, chats };

  return {
    async *listConversations(signal) {
      const scope = scopeOf(signal, "background");
      await requireGrant(api, "messages", scope);
      yield* listConversations({ api, messages, people, chats, undocumented, now }, scope);
    },
    async *poll(range, signal) {
      const scope = scopeOf(signal, "background");
      await requireGrant(api, "messages", scope);
      yield* poll.read(range, scope);
    },
    async history(input, signal) {
      const scope = scopeOf(signal, "interactive");
      await requireGrant(api, "messages", scope);
      return readHistory(reading, input, scope);
    },
    async refresh(refs, signal) {
      const scope = scopeOf(signal, "interactive");
      await requireGrant(api, "messages", scope);
      return refreshMessages(reading, refs, scope);
    },
    async send(input, signal) {
      const scope = scopeOf(signal, "interactive");
      await requireGrant(api, "send", scope);
      return sendMessage({ api, messages, people, logger }, input, scope);
    },
  };
}

/** 没有授权时一次请求都不发。登录和刷新令牌时已经报告过，这里不重复报告。 */
async function requireGrant(api: FeishuApi, grant: GrantId, scope: CallScope): Promise<void> {
  const { scopes } = await api.account(scope);
  const missing = missingScopes(grant, scopes);
  if (missing.length > 0)
    throw new ConnectorError("permission-missing", { detail: missing.slice(0, 3).join(" ") });
}

interface ReadingDeps {
  messages: MessageApi;
  assembler: MessageAssembler;
  chats: ChatDirectory;
}

async function readHistory(
  { messages, assembler, chats }: ReadingDeps,
  { conversationId, threadId, before, limit }: RemoteHistoryInput,
  scope: CallScope,
): Promise<RemoteMessage[]> {
  if (limit <= 0) return [];
  // 话题不能按时间查，只能从最新的往回翻。
  const [container, options] = threadId
    ? [{ type: "thread", id: threadId } as const, { limit, newestFirst: true }]
    : [{ type: "chat", id: conversationId } as const, { before, limit, newestFirst: true }];
  const records: MessageRecord[] = [];
  for await (const page of messages.list(container, options, scope)) {
    records.push(...page.filter(({ sentAt }) => sentAt < before));
    if (records.length >= limit) break;
  }
  if (records.length === 0) return [];
  const { kind } = await chats.describe(conversationId, scope);
  const located = records
    .slice(0, limit)
    .toReversed()
    .map((record): LocatedMessage => ({ record, conversationId, kind }));
  return assembler.assemble(located, { withReadState: false }, scope);
}

async function refreshMessages(
  { messages, assembler, chats }: ReadingDeps,
  refs: readonly RemoteMessageRef[],
  scope: CallScope,
): Promise<RemoteMessageNow[]> {
  const fetched = await messages.fetch(
    refs.map(({ messageId }) => messageId),
    scope,
  );
  const recalled: RemoteMessageNow[] = [];
  const located: LocatedMessage[] = [];
  for (const { conversationId, messageId } of refs) {
    const result = fetched.get(messageId);
    if (result?.state === "recalled" || (result?.state === "read" && result.record.recalled))
      recalled.push({ messageId, recalled: true });
    else if (result?.state === "read") {
      const kind = await kindOf(chats, conversationId, scope);
      if (kind) located.push({ record: result.record, conversationId, kind });
    }
  }
  const current = await assembler.assemble(located, { withReadState: true }, scope);
  return [
    ...recalled,
    ...current.map((message) => ({ messageId: message.id, recalled: false as const, message })),
  ];
}

/** 查不清楚的那条不返回，不影响其余的。 */
async function kindOf(chats: ChatDirectory, conversationId: string, scope: CallScope) {
  try {
    return (await chats.describe(conversationId, scope)).kind;
  } catch (error) {
    if (!isItemFailure(error)) throw error;
    return null;
  }
}
