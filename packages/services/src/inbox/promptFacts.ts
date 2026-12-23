import { type InboxTodo, InboxError } from "@mcode/shared";
import type { ConnectorMessaging } from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { findAccount } from "./accountState.js";
import { findConversation } from "./conversationStore.js";
import type { InboxDatabase } from "./database.js";
import { confirmedDue } from "./dueDates.js";
import { failureFields } from "./failure.js";
import type { PromptConversation } from "./prompts.js";
import type { TodoReply } from "./replySchemas.js";
import { oneLine, type Transcript } from "./transcript.js";

const MAX_TODO_CHARS = 100;
const MAX_TODOS = 8;

interface FactsDependencies {
  database: InboxDatabase;
  messaging: ConnectorMessaging;
  logger: ServiceLogger;
}

/** 提示词里要写的会话情况。读不到本人的名字时照常整理。 */
export async function readConversationFacts(
  { database, messaging, logger }: FactsDependencies,
  conversationId: string,
): Promise<PromptConversation> {
  const conversation = await database.read((db) => findConversation(db, conversationId), null);
  if (!conversation) throw new InboxError("not-found");
  const account = await findAccount(messaging, conversation.account_id).catch((error: unknown) => {
    logger.warn(undefined, "inbox account unavailable", failureFields(error));
    return null;
  });
  return { title: conversation.title, kind: conversation.kind, myName: account?.name ?? null };
}

/** 编号换成真实的消息 id；期限在原话里找不到依据的去掉。 */
export function toTodos(replies: readonly TodoReply[], transcript: Transcript): InboxTodo[] {
  return replies.slice(0, MAX_TODOS).map((reply) => ({
    text: oneLine(reply.text, MAX_TODO_CHARS),
    due: confirmedDue(reply.due, reply.dueWords, transcript.all()),
    messageId: transcript.find(reply.message)?.id ?? null,
  }));
}
