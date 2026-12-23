import type { CallScope, FeishuApi } from "./apiClient.js";
import { isLocalFailure } from "./apiErrors.js";
import { createExpiringMap } from "./expiringMap.js";
import { fieldsOf, listOf, optionalText, textOf } from "./payload.js";
import { USER_NAME_SCOPE } from "./scopes.js";

const PER_REQUEST = 10;
const NAMES_KEPT_MS = 7 * 24 * 60 * 60_000;
const MAX_NAMES = 10_000;

/** 机器人和应用也会出现在发送者里，它们的编号不能拿去查姓名。 */
export function isPersonId(id: string): boolean {
  return id.startsWith("ou_");
}

export interface PeopleNames {
  /** 查到的姓名；没有权限或查不到的不在里面。 */
  lookup(ids: readonly string[], scope: CallScope): Promise<ReadonlyMap<string, string>>;
  /** 别的接口顺带给出的姓名，记下来就不用再查。 */
  learn(id: string, name: string): void;
  nameOf(id: string): string | null;
  /** 本人在这个应用里的编号；只问一次。 */
  self(scope: CallScope): Promise<string>;
}

/** 平台多数地方只给编号。姓名只留在内存里，会话关闭就没有了。 */
export function createPeopleNames(api: FeishuApi, now: () => number): PeopleNames {
  /** null 表示查过了但平台没有给。 */
  const known = createExpiringMap<string, string | null>({
    now,
    ttlMs: NAMES_KEPT_MS,
    limit: MAX_NAMES,
  });
  let self: string | null = null;

  const askNames = async (ids: readonly string[], scope: CallScope) => {
    const request = {
      route: "user-names",
      method: "POST",
      path: "/contact/v3/users/basic_batch",
      query: { user_id_type: "open_id" },
      body: { user_ids: ids },
    } as const;
    const { users } = await api.data(request, scope);
    for (const id of ids) known.set(id, null);
    for (const item of listOf(users ?? [])) {
      const user = fieldsOf(item);
      known.set(textOf(user.user_id), optionalText(user.name));
    }
  };

  return {
    async lookup(ids, scope) {
      const wanted = [...new Set(ids)];
      const unknown = wanted.filter((id) => known.get(id) === undefined);
      const { scopes } = await api.account(scope);
      if (scopes.includes(USER_NAME_SCOPE)) {
        try {
          for (let start = 0; start < unknown.length; start += PER_REQUEST)
            await askNames(unknown.slice(start, start + PER_REQUEST), scope);
        } catch (error) {
          // 少几个姓名不影响正文，只在账号本身有问题时停下。
          if (!isLocalFailure(error)) throw error;
        }
      }
      return new Map(
        wanted.flatMap((id) => {
          const name = known.get(id);
          return name ? [[id, name] as const] : [];
        }),
      );
    },
    learn: (id, name) => known.set(id, name),
    nameOf: (id) => known.get(id) ?? null,
    async self(scope) {
      if (self !== null) return self;
      const user = await api.data({ route: "user-info", path: "/authen/v1/user_info" }, scope);
      const id = textOf(user.open_id);
      const name = optionalText(user.name);
      if (name) known.set(id, name);
      self = id;
      return id;
    },
  };
}
