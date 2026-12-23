import { InboxError } from "@mcode/shared";
import type { IInboxService } from "./contract.js";

/** 手机上能看、能改草稿、能确认发送。选模型、改会话的处理方式和其他设置只在电脑上做。 */
const MOBILE_METHODS: ReadonlySet<string> = new Set([
  "getOverview",
  "listItems",
  "getItem",
  "editItem",
  "editDraft",
  "confirmSend",
  "resolveSend",
  "listConversations",
  "listDigests",
  "createDigest",
] satisfies ReadonlyArray<keyof IInboxService>);

/** 给手机远控的收件箱。用允许名单，以后新增的方法默认在手机上拒绝。 */
export function scopeInboxServiceForMobile(service: IInboxService): IInboxService {
  const refuse = async (): Promise<never> => {
    throw new InboxError("not-allowed-here");
  };
  return new Proxy({} as IInboxService, {
    get: (_target, key) => {
      // then 和 on* 会被当作 Promise 或事件订阅来探测，不能伪装成方法。
      if (typeof key !== "string" || key === "then" || /^on[A-Z]/u.test(key)) return undefined;
      if (!MOBILE_METHODS.has(key)) return refuse;
      const method = service[key as keyof IInboxService] as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => method.apply(service, args);
    },
  });
}
