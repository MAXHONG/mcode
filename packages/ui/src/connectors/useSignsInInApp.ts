import type { ConnectorDescriptor } from "@mcode/shared";
import { useOfficialSignInAvailable } from "@/company-sites/index.js";

/**
 * 登录时能不能把官方页面直接显示在 Mcode 里。能的话，那份网页登录和账号的授权是两回事，
 * 退出账号时要另外退出。
 */
export function useSignsInInApp(connector: ConnectorDescriptor | null): boolean {
  return useOfficialSignInAvailable() && connector?.signInInApp === true;
}
