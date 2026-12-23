import { ConnectorError } from "@mcode/shared";
import { ACCOUNT_ISSUES } from "./failure.js";
import type { RemoteConversation, RemoteMessageBatch } from "./messages.js";

const DAILY_MINUTES = 24 * 60;
/** 遇到不认识的会话，或上次没有列成时，最多隔这么久再列一次。 */
const EARLY_MINUTES = 10;

/** 会话列表什么时候重新列。只在内存里：换一个进程负责时重新列一次。 */
export class ConversationListing {
  private readonly known = new Set<string>();
  private readonly unknown = new Set<string>();
  private listedAt: number | null = null;
  /** 上次没有列成的原因。消息照常收，只是少了会话名和读不到的会话。 */
  issue: ConnectorError | null = null;

  constructor(private readonly minuteMs: number) {}

  get due(): boolean {
    if (this.listedAt === null) return true;
    const early = this.issue !== null || this.unknown.size > 0;
    const minutes = early ? EARLY_MINUTES : DAILY_MINUTES;
    return Math.abs(Date.now() - this.listedAt) >= minutes * this.minuteMs;
  }

  /** 从收到的消息里发现列表里没有的会话。 */
  see(batch: RemoteMessageBatch): void {
    for (const { conversationId } of [...batch.messages, ...batch.gaps])
      if (!this.known.has(conversationId)) this.unknown.add(conversationId);
  }

  async list(
    batches: AsyncIterable<readonly RemoteConversation[]>,
    save: (batch: readonly RemoteConversation[]) => Promise<void>,
  ): Promise<void> {
    this.listedAt = Date.now();
    try {
      for await (const batch of batches) {
        await save(batch);
        for (const { id } of batch) this.known.add(id);
      }
    } catch (error) {
      if (!(error instanceof ConnectorError) || ACCOUNT_ISSUES.has(error.code)) throw error;
      this.issue = error;
      return;
    }
    this.issue = null;
    // 列完仍然没有的，平台就是不列它（例如单聊），不用再为它重新列。
    for (const id of this.unknown) this.known.add(id);
    this.unknown.clear();
  }
}
