import type { ConnectorGrantState } from "@mcode/shared";
import { z } from "zod";
import type {
  RemoteConversation,
  RemoteMessage,
  RemoteMessageBatch,
  RemoteMessageNow,
  RemoteSendResult,
} from "#src/connectors/messages.js";
import { PROTOCOL_LIMITS } from "./limits.js";
import { count, cursor, identifier, line, link, text, timestamp } from "./wireText.js";

const MAX_NAME_CHARS = 200;
const MAX_TEXT_CHARS = 100_000;
const MAX_QUOTE_CHARS = 10_000;
const MAX_ATTACHMENTS = 100;
const MAX_GRANTS = 50;

const conversationKind = z.enum(["direct", "group"]);
const unreadableReason = z.enum(["encrypted", "restricted", "needs-app", "no-access"]);
const name = line(MAX_NAME_CHARS);

export const conversationSchema: z.ZodType<RemoteConversation> = z.object({
  id: identifier,
  title: name,
  kind: conversationKind,
  muted: z.boolean(),
  url: link,
  unreadable: unreadableReason.nullable(),
});

export const messageSchema: z.ZodType<RemoteMessage> = z.object({
  id: identifier,
  conversationId: identifier,
  conversationTitle: name.nullable(),
  conversationKind,
  threadId: identifier.nullable(),
  sender: z.object({
    id: identifier,
    name: name.nullable(),
    kind: z.enum(["user", "app", "unknown"]),
  }),
  mine: z.boolean(),
  mentionsMe: z.boolean(),
  mentionedDirectly: z.boolean().optional(),
  mentionsAll: z.boolean(),
  sentAt: timestamp,
  updatedAt: timestamp,
  kind: z.enum(["text", "image", "file", "audio", "card", "system", "encrypted", "other"]),
  text: text(MAX_TEXT_CHARS),
  quote: z
    .object({
      messageId: identifier.nullable(),
      senderName: name.nullable(),
      text: text(MAX_QUOTE_CHARS),
    })
    .nullable(),
  attachments: z.array(z.object({ name, sizeBytes: count.nullable() })).max(MAX_ATTACHMENTS),
  recalled: z.boolean(),
  read: z.boolean().nullable(),
});

export const gapsSchema: z.ZodType<RemoteMessageBatch["gaps"]> = z
  .array(z.object({ conversationId: identifier, reason: unreadableReason }))
  .max(PROTOCOL_LIMITS.maxPageItems);

export const historySchema = z.object({
  items: z.array(messageSchema).max(PROTOCOL_LIMITS.maxPageItems),
});

const messageNow: z.ZodType<RemoteMessageNow> = z.discriminatedUnion("recalled", [
  z.object({ messageId: identifier, recalled: z.literal(true) }),
  z.object({ messageId: identifier, recalled: z.literal(false), message: messageSchema }),
]);

export const refreshedSchema = z.object({
  items: z.array(messageNow).max(PROTOCOL_LIMITS.maxPageItems),
});

export const sendResultSchema: z.ZodType<RemoteSendResult> = z.discriminatedUnion("state", [
  z.object({ state: z.literal("sent"), messageId: identifier.nullable() }),
  z.object({ state: z.literal("accepted"), receipt: cursor }),
  z.object({ state: z.literal("unknown") }),
]);

export const grantStatesSchema: z.ZodType<ConnectorGrantState[]> = z
  .array(
    z.object({
      id: identifier,
      state: z.enum(["granted", "missing", "pending-review", "expired"]),
    }),
  )
  .max(MAX_GRANTS);

/** 没有内容的回应：只要求是对象。 */
export const emptySchema = z.object({});
