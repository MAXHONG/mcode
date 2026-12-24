import type { ConnectorError, ConnectorGrantState } from "@mcode/shared";
import { FeishuApiError } from "./apiErrors.js";
import { grantState, type GrantId } from "./scopes.js";

/** 一次会话里哪些接口被平台以没有权限拒绝过；读和写共用一份，报告的授权状态才不会互相打架。 */
export interface GrantWatch {
  recovered(operation: string): void;
  /** 只有用户收回了授权才算；grant 为 null 的接口用不了只是少一点内容，不报告。 */
  refused(operation: string, grant: GrantId | null, error: ConnectorError): void;
}

/** 应用还没开通这项权限，可能在等管理员审核；登录时已经记下，不能改成“没有授权”。 */
const APP_LACKS_SCOPE = 99991672;

export function createGrantWatch(report: (states: ConnectorGrantState[]) => void): GrantWatch {
  const refused = new Map<string, GrantId>();
  return {
    recovered(operation) {
      const grant = refused.get(operation);
      if (!grant) return;
      refused.delete(operation);
      // 同一项授权的接口全部恢复之后，才报告它正常。
      if (![...refused.values()].includes(grant)) report([grantState(grant, "granted")]);
    },
    refused(operation, grant, error) {
      if (!grant || error.code !== "permission-missing") return;
      if (error instanceof FeishuApiError && error.platformCode === APP_LACKS_SCOPE) return;
      refused.set(operation, grant);
      report([grantState(grant, "missing")]);
    },
  };
}
