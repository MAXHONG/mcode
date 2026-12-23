import {
  ServiceChannels,
  type AgentAskInput,
  type AgentCandidate,
  type AgentContact,
  type AgentQuestion,
} from "@mcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/** 向公司里的机器人提问（实验）。设置里没有开启时全部抛 conflict。手机不提供这个服务。 */
export interface IInboxAgentsService {
  searchAgents(input: {
    accountId: string;
    query: string;
  }): Promise<{ items: AgentCandidate[]; more: boolean }>;
  listContacts(): Promise<AgentContact[]>;
  /** agentId 必须是这次搜索给出来的。 */
  addContact(input: { accountId: string; agentId: string }): Promise<AgentContact>;
  /** 连同问答记录一起从本机删除；平台里的聊天记录不受影响。 */
  removeContact(input: { contactId: string }): Promise<void>;
  /** 新的在前。 */
  listQuestions(input: {
    contactId: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: AgentQuestion[]; total: number }>;
  /** 用户在确认框点击后调用，立即返回；回复到了会广播。上一个还没答完时抛 busy。 */
  ask(input: AgentAskInput): Promise<AgentQuestion>;
  /** 再查一次回复，或停止查询。 */
  check(input: { questionId: string; active: boolean }): Promise<AgentQuestion>;
  resolveSend(input: { questionId: string; delivered: boolean }): Promise<AgentQuestion>;
}

export const IInboxAgentsService = createServiceDescriptor<IInboxAgentsService>(
  ServiceChannels.InboxAgents,
);
