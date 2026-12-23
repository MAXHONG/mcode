import { ConnectorError } from "@mcode/shared";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { ACCOUNT_ISSUES } from "./documentFacts.js";
import { fieldsOf, listOf, optionalText, textOf } from "./payload.js";
import { USER_NAME_SCOPE } from "./scopes.js";

const PER_REQUEST = 10;

export interface PeopleNames {
  /** 查到的姓名；没有权限或查不到的不在里面。 */
  lookup(ids: readonly string[], scope: CallScope): Promise<ReadonlyMap<string, string>>;
}

/** 文档里的“@某人”只有编号。姓名只留在内存里，会话关闭就没有了。 */
export function createPeopleNames(api: FeishuApi): PeopleNames {
  const known = new Map<string, string>();
  return {
    async lookup(ids, scope) {
      const { scopes } = await api.account(scope);
      if (!scopes.includes(USER_NAME_SCOPE)) return known;
      const wanted = [...new Set(ids)].filter((id) => !known.has(id));
      try {
        for (let start = 0; start < wanted.length; start += PER_REQUEST) {
          const data = await api.data(
            {
              route: "user-names",
              method: "POST",
              path: "/contact/v3/users/basic_batch",
              query: { user_id_type: "open_id" },
              body: { user_ids: wanted.slice(start, start + PER_REQUEST) },
            },
            scope,
          );
          for (const item of listOf(data.users ?? [])) {
            const user = fieldsOf(item);
            const name = optionalText(user.name);
            if (name) known.set(textOf(user.user_id), name);
          }
        }
      } catch (error) {
        // 少几个姓名不影响正文，只在账号本身有问题时停下。
        if (!(error instanceof ConnectorError) || ACCOUNT_ISSUES.has(error.code)) throw error;
      }
      return known;
    },
  };
}
