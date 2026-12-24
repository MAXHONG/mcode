import { optionalText, requireList, requireObject } from "./shape.js";

/** 通讯录里的本人。组织和编号缺一个都认不出是谁。 */
export interface OwnProfile {
  corpId: string | null;
  userId: string | null;
  name: string | null;
  organization: string | null;
}

/** get_current_user_profile 的结果。 */
export function readOwnProfile(body: Record<string, unknown>): OwnProfile {
  const [profile] = requireList(body, "result");
  const person = requireObject(requireObject(profile).orgEmployeeModel);
  return {
    corpId: optionalText(person, "corpId"),
    userId: optionalText(person, "userId"),
    name: optionalText(person, "orgUserName"),
    organization: optionalText(person, "orgName"),
  };
}
