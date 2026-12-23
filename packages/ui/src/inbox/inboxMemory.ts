import { createPageMemory } from "@/panel-kit/index.js";
import type { InboxFilters } from "./useInboxItems.js";
import type { ConversationFilters } from "./useConversations.js";

export type InboxTab = "messages" | "digests" | "conversations" | "rules" | "agents" | "settings";

export const useInboxMemory = createPageMemory<{
  tab: InboxTab;
  filters: InboxFilters;
  item: string | null;
  conversations: ConversationFilters;
  agentContact: string | null;
  /** 还没有发出的问题，按机器人分开。 */
  agentQuestions: Readonly<Record<string, string>>;
}>();
