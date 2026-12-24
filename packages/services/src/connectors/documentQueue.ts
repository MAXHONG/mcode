import { untilAborted } from "./abort.js";

/** 同一篇文档的写请求一个一个来，几个账号一起算。 */
export class DocumentQueue {
  /** 每一篇排在最后的那一个，它结束后才轮到下一个。 */
  private readonly last = new Map<string, Promise<void>>();

  /** 等到轮到自己，返回交还的函数。排队时取消就抛 signal.reason，不影响后面的。 */
  async enter(document: string, signal: AbortSignal): Promise<() => void> {
    const before = this.last.get(document) ?? Promise.resolve();
    const turn = Promise.withResolvers<void>();
    const last = before.then(() => turn.promise);
    this.last.set(document, last);
    void last.then(() => {
      if (this.last.get(document) === last) this.last.delete(document);
    });
    try {
      await untilAborted(before, signal);
    } catch (error) {
      turn.resolve();
      throw error;
    }
    return turn.resolve;
  }
}
