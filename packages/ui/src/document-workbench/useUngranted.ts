import { useCallback } from "react";
import type { AssistantDocument } from "@mcode/shared";
import {
  useConnectorGrantNames,
  useGrantRequest,
  useHasGrants,
  type ConnectorSignInRequest,
} from "@/connectors/index.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 同一个账号里因为还没有授权没读的几篇，点一次一起补。 */
export interface Ungranted {
  key: string;
  documents: AssistantDocument[];
  request: ConnectorSignInRequest;
  /** 后来已经在别处授权好了，点了直接接着读。 */
  isHeld: boolean;
  label: string;
}

/** 点了这里的按钮能补上的几篇。退出了登录、在等管理员审核的不算。 */
export function useUngranted(): (documents: readonly AssistantDocument[]) => Ungranted[] {
  const { text } = useWorkbenchText();
  const grantNames = useConnectorGrantNames();
  const grantRequest = useGrantRequest();
  const hasGrants = useHasGrants();
  return useCallback(
    (documents) => {
      const groups = Map.groupBy(
        documents.filter(({ connector, coverage }) => connector && coverage.grant),
        ({ connector, accountId }) => `${connector}:${accountId}`,
      );
      return [...groups].flatMap(([key, own]): Ungranted[] => {
        const { connector, accountId } = own[0]!;
        const connectorId = connector!;
        const grants = [...new Set(own.map(({ coverage }) => coverage.grant!))];
        const lacking = grants.filter((id) => grantRequest(connectorId, accountId, id));
        const wanted = lacking.length > 0 ? lacking : grants;
        const request = { connectorId, accountId, grants: wanted };
        const isHeld = hasGrants(request);
        if (lacking.length === 0 && !isHeld) return [];
        const names = grantNames(connectorId, wanted) ?? "";
        const label = isHeld ? text("grant.readNow") : text("grant.action", { grants: names });
        return [{ key, documents: own, request, isHeld, label }];
      });
    },
    [grantNames, grantRequest, hasGrants, text],
  );
}
