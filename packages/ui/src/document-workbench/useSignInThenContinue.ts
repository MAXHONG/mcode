import { useCallback, useEffect, useRef, useState } from "react";
import { useHasGrants, useIsLoggingIn, type ConnectorSignInRequest } from "@/connectors/index.js";

/** 授权好以后接着做的事。 */
export interface AfterGrant {
  /** missing 是用户没有同意的几项。 */
  run(missing: readonly string[]): void;
  /** 只是读：用户关掉登录窗口、过一会儿才在浏览器里点完的，也接着做。会改文档的要他回来再点一次。 */
  readsOnly: boolean;
}

/** 在对话里登录、补授权，好了就接着做刚才点的那一下，不用重新说。 */
export function useSignInThenContinue(refresh: () => void) {
  const hasGrants = useHasGrants();
  const isLoggingIn = useIsLoggingIn();
  const [request, setRequest] = useState<ConnectorSignInRequest | null>(null);
  const waiting = useRef<(AfterGrant & { request: ConnectorSignInRequest }) | null>(null);

  const open = useCallback(
    (wanted: ConnectorSignInRequest, after: AfterGrant | null = null) => {
      waiting.current = null;
      if (after && hasGrants(wanted)) return after.run([]);
      waiting.current = after && { ...after, request: wanted };
      setRequest(wanted);
    },
    [hasGrants],
  );
  const finish = useCallback((missing: readonly string[]) => {
    const after = waiting.current;
    waiting.current = null;
    after?.run(missing);
  }, []);
  const handleSucceeded = useCallback(
    ({ missingGrants }: { missingGrants: string[] }) => {
      finish(missingGrants);
      refresh();
    },
    [finish, refresh],
  );
  // 登录窗口关掉以后不再回调，只能看账号有没有变。要等这一次登录整个走完：只同意了第一项就去读，后面才授权的
  // 表格会读不到。
  useEffect(() => {
    const after = waiting.current;
    if (!after?.readsOnly || isLoggingIn(after.request.accountId)) return;
    if (hasGrants(after.request)) finish([]);
  }, [finish, hasGrants, isLoggingIn]);

  return { request, open, handleSucceeded };
}
