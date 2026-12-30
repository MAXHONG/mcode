import { useMemo, useSyncExternalStore } from "react";
import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorIssue,
  ConnectorsOverview,
} from "@mcode/shared";
import type { MessagesCandidate } from "./contract.js";
import { grantsOf, receivesMessages } from "./connectorGrants.js";
import { useConnectorsOverview, useConnectorsOverviewStore } from "./connectorsOverviewStore.js";
import { useAccountName, useConnectorText } from "./connectorText.js";
import { isAvailable } from "./connectorView.js";

interface Candidate {
  connector: ConnectorDescriptor;
  account: ConnectorAccount;
}

function candidatesIn(overview: ConnectorsOverview | null): Candidate[] {
  if (!overview) return [];
  return overview.accounts.flatMap((account) => {
    const connector = overview.connectors.find(({ id }) => id === account.connectorId);
    return connector?.capabilities.messages &&
      isAvailable(overview, connector.id) &&
      account.signedIn &&
      !receivesMessages(account) &&
      grantsOf(connector, "messages").length > 0
      ? [{ connector, account }]
      : [];
  });
}

/** 上次没有开成的原因：正显示着结果的那次登录，或收取时记下的。 */
function blockedIssue(
  { logins }: ConnectorsOverview,
  account: ConnectorAccount,
  receive: readonly string[],
): ConnectorIssue | null {
  const ended = logins.flatMap(({ accountId, grants, step }) =>
    grants.some((id) => receive.includes(id)) &&
    ((step.kind === "failed" && accountId === account.id) ||
      (step.kind === "succeeded" && step.accountId === account.id))
      ? [step.issue]
      : [],
  );
  return (
    [...ended, account.messages?.issue].find((issue) => issue?.code === "blocked-by-admin") ?? null
  );
}

/** 能收消息、已经登录、还没有开启的账号。带来连接器的插件没在运行时开启不了，不算。 */
export function useMessagesCandidates(): readonly MessagesCandidate[] {
  const { overview } = useConnectorsOverview().state;
  const text = useConnectorText();
  const nameOf = useAccountName();
  return useMemo(
    () =>
      candidatesIn(overview).map(({ connector, account }) => {
        const receive = grantsOf(connector, "messages");
        const grants = receive.map(({ id }) => id);
        const reply = grantsOf(connector, "send");
        const [setup] = receive.flatMap((grant) => (grant.setup ? [grant.setup] : []));
        const describe = (list: typeof receive) =>
          list.map((grant) => text(grant.description)).join("\n");
        return {
          accountId: account.id,
          connectorId: connector.id,
          accountName: nameOf(account).full,
          grants,
          description: describe(receive),
          reply:
            reply.length > 0
              ? {
                  grants: reply.map(({ id }) => id),
                  description: describe(reply),
                  chosen: account.grants.some(({ id }) => reply.some((grant) => grant.id === id)),
                }
              : null,
          setup: setup ? text(setup) : null,
          blocked: overview && blockedIssue(overview, account, grants),
        };
      }),
    [nameOf, overview, text],
  );
}

const subscribeNothing = () => () => {};

/** 只在有没有变了时重新渲染，给侧栏入口用。 */
export function useHasMessagesCandidate(): boolean {
  const store = useConnectorsOverviewStore();
  return useSyncExternalStore(store?.subscribe ?? subscribeNothing, () =>
    store ? candidatesIn(store.getState().overview).length > 0 : false,
  );
}
