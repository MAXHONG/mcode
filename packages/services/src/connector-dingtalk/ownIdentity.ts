import { ConnectorError } from "@mcode/shared";
import type { ConnectorSessionContext } from "../connectors/driver.js";
import { readMessagesEntry } from "./credentials.js";
import { isInconclusive } from "./failures.js";
import { readOwnProfile } from "./profile.js";
import type { ToolCaller } from "./toolCaller.js";

/** 本人在钉钉里的编号。评论作者、版本是谁存的都只给编号，要靠它认出是不是本人。 */
export interface OwnPerson {
  corpId: string;
  userId: string;
}

/**
 * 查一次就记住。问不到时返回 null，由调用方写成“不知道是不是本人”，不能让读评论因此失败；
 * 只是暂时连不上的下次再问。
 */
export function createOwnIdentity(
  { secrets }: ConnectorSessionContext,
  caller: ToolCaller,
): (signal: AbortSignal) => Promise<OwnPerson | null> {
  let known: OwnPerson | null = null;
  let unavailable = false;
  return async (signal) => {
    if (known || unavailable) return known;
    known = personOf(readMessagesEntry(await secrets.read())?.profile ?? null);
    if (known) return known;
    try {
      const { corpId, userId } = readOwnProfile(await caller.ownProfile(signal));
      known = corpId && userId ? { corpId, userId } : null;
      unavailable = known === null;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ConnectorError)) throw error;
      unavailable = isInconclusive(error);
    }
    return known;
  };
}

/** 收消息的登录记着 corpId:userId。 */
function personOf(profile: string | null): OwnPerson | null {
  const [corpId, userId, extra] = profile?.split(":") ?? [];
  return corpId && userId && extra === undefined ? { corpId, userId } : null;
}
