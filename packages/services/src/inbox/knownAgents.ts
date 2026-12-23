import { type InboxDb, statement } from "./database.js";

/**
 * 发送人是不是已添加的智能体。有的平台不说发送人是不是机器人，只能靠它认出来：它说的话不自动回复，
 * 单聊里的也不当成有人在等答复，不自动交给模型。
 */
export function isKnownAgent(
  db: InboxDb,
  message: { conversation_id: string; sender_id: string },
): boolean {
  const known = statement(
    db,
    `SELECT 1 FROM conversations c JOIN agent_contacts a ON a.account_id = c.account_id
      WHERE c.id = ? AND a.agent_id = ?`,
  ).get(message.conversation_id, message.sender_id);
  return known !== undefined;
}
