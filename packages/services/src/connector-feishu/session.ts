import { ConnectorError } from "@mcode/shared";
import type {
  ConnectorDocuments,
  ConnectorSession,
  ConnectorSessionContext,
} from "#src/connectors/driver.js";
import { createFeishuApi, type CallScope } from "./apiClient.js";
import type { FeishuDriverOptions } from "./contract.js";
import { readSecrets } from "./credentials.js";
import { verifyDocuments } from "./documentFacts.js";
import { createEditing } from "./editing/index.js";
import { originsOf } from "./endpoints.js";
import { createGrantWatch } from "./grantWatch.js";
import { listDocuments } from "./listing.js";
import { createMessages } from "./messages.js";
import { revokeToken } from "./oauthClient.js";
import { openDocument } from "./openDocument.js";
import { createPeopleNames } from "./people.js";
import { searchDocuments } from "./search.js";
import { listSources, resolveLink } from "./sources.js";
import { createUserTokens } from "./userTokens.js";
import { createFeishuWriter } from "./writeClient.js";

export function openSession(
  context: ConnectorSessionContext,
  options: FeishuDriverOptions,
  wait: (ms: number, signal: AbortSignal) => Promise<void>,
): ConnectorSession {
  const closed = new AbortController();
  const tokens = createUserTokens(context, options, wait);
  const grants = createGrantWatch((states) => context.reportGrants(states));
  const api = createFeishuApi(context, options, tokens, grants, wait);
  const writer = createFeishuWriter(context, options, tokens, grants);
  const people = createPeopleNames(api, () => context.now());
  const scopeOf = (signal: AbortSignal, priority: CallScope["priority"]): CallScope => ({
    signal: AbortSignal.any([signal, closed.signal, context.signal]),
    priority,
  });

  const documents: ConnectorDocuments = {
    listSources: (cursor, signal) => listSources(api, cursor, scopeOf(signal, "interactive")),
    resolveLink: (url, signal) => resolveLink(api, url, scopeOf(signal, "interactive")),
    list: ({ remoteId }, signal) =>
      listDocuments(api, remoteId, scopeOf(signal, "background"), context.logger),
    verify: (refs, signal) => verifyDocuments(api, refs, scopeOf(signal, "background")),
    open: (document, { knownVersion, purpose, signal }) =>
      openDocument(
        api,
        people,
        document,
        knownVersion,
        scopeOf(signal, purpose === "read" ? "background" : "interactive"),
      ),
    search: (terms, limit, signal) =>
      searchDocuments(api, terms, limit, scopeOf(signal, "interactive")),
  };

  return {
    documents,
    messages: createMessages(context, api, people, scopeOf),
    editing: createEditing({ api, writer, people, context, wait, scopeOf }),
    async revoke() {
      await tokens.settle();
      const { app, tokens: user } = readSecrets(await context.secrets.read());
      if (!app || !user) return false;
      const { accounts } = originsOf(app.brand, options);
      const revoke = (type: "refresh_token" | "access_token", value: string) =>
        revokeToken(context, accounts, app, { value, type }, context.signal);
      try {
        // 先撤销能换新的那个；访问令牌即使没撤销成功，两小时内也会失效。
        if (user.refreshToken) await revoke("refresh_token", user.refreshToken);
        await revoke("access_token", user.accessToken);
        return true;
      } catch (error) {
        if (!(error instanceof ConnectorError)) throw error;
        context.logger.warn("feishu revoke failed", { code: error.code });
        return false;
      }
    },
    async close() {
      closed.abort(new ConnectorError("interrupted"));
      // 已经发出的刷新要等新令牌落盘，旧令牌此时可能已经作废。
      await tokens.settle();
    },
  };
}
