import {
  CONNECTOR_PROTOCOL_VERSION,
  type ConnectorToHost,
  type HostToConnector,
  type InitializeParams,
} from "@mcode/shared/connector-protocol";
import type {
  ConnectorContext,
  ConnectorDefinition,
  ConnectorDocuments,
  ConnectorPrompter,
  ConnectorSession,
} from "../contract.js";
import { ConnectorError } from "../connectorError.js";
import { removeLeftovers } from "../files.js";
import type { ConnectorMessages } from "../messages.js";
import { untilAborted } from "./abort.js";
import { toWireContent } from "./content.js";
import { createLogger } from "./logger.js";
import { ListingPages, split } from "./pages.js";
import { MethodNotFound, type Peer } from "./peer.js";
import { SecretStore } from "./secrets.js";
import { UsageCounter } from "./usage.js";

/** close() 最多等这么久；Mcode 在 1.5 秒后会强制结束进程。 */
const CLOSE_MS = 1_000;

type Params<M extends keyof HostToConnector> = Parameters<HostToConnector[M]>[0];
type Result<M extends keyof HostToConnector> = Awaited<ReturnType<HostToConnector[M]>>;
type Handlers = {
  [M in keyof HostToConnector]?: (params: Params<M>, signal: AbortSignal) => Promise<Result<M>>;
};

/** 把 Mcode 的调用对到连接器的方法上。每个进程只有一个。 */
export class Dispatcher {
  private readonly ending = new AbortController();
  private readonly pages = new ListingPages();
  private readonly secrets: SecretStore;
  private readonly usage: UsageCounter;
  private launch: InitializeParams | null = null;
  private session: ConnectorSession | null = null;
  private signingIn = false;

  constructor(
    private readonly definition: ConnectorDefinition,
    private readonly peer: Peer,
  ) {
    this.secrets = new SecretStore(peer);
    this.usage = new UsageCounter(peer);
  }

  async handle(method: string, params: object, signal: AbortSignal): Promise<unknown> {
    const handler = Object.hasOwn(this.handlers, method)
      ? this.handlers[method as keyof HostToConnector]
      : undefined;
    if (!handler) throw new MethodNotFound();
    try {
      return await (handler as (params: object, signal: AbortSignal) => Promise<unknown>)(
        params,
        signal,
      );
    } finally {
      this.usage.flush();
    }
  }

  /** 正在换令牌的要等它落盘，其余一律停下。 */
  async shutdown(): Promise<void> {
    this.pages.closeAll();
    const closing = this.secrets.idle().then(() => this.session?.close?.());
    await untilAborted(closing, AbortSignal.timeout(CLOSE_MS)).catch(() => undefined);
    this.ending.abort(new ConnectorError("interrupted"));
    this.usage.flush();
  }

  private readonly handlers: Handlers = {
    initialize: async (params) => {
      if (this.launch) throw new ConnectorError("invalid-request");
      this.launch = params;
      if (params.mode === "account") await removeLeftovers(params.directory);
      return { protocolVersion: CONNECTOR_PROTOCOL_VERSION };
    },
    ping: async () => ({}),

    signIn: async (params, signal) => {
      if (this.launched().mode !== "sign-in" || this.signingIn)
        throw new ConnectorError("invalid-request");
      this.signingIn = true;
      const context = this.context(signal);
      return this.definition.signIn(params, this.prompter(signal), context);
    },
    revoke: async () => ({ revoked: (await this.account().revoke?.()) ?? false }),

    "documents/listSources": async ({ cursor }, signal) => {
      const { items, nextCursor } = await this.documents().listSources(cursor, signal);
      return nextCursor === null ? { items, complete: true } : { items, nextCursor };
    },
    "documents/resolveLink": ({ url }, signal) => this.documents().resolveLink(url, signal),
    "documents/list": ({ source, cursor }, signal) => {
      const documents = this.documents();
      return this.pages.next(
        cursor,
        (stop) => itemPages(documents.list(source, stop)),
        { items: [] },
        signal,
      );
    },
    "documents/verify": async (params, signal) => ({
      items: await this.documents().verify(params.documents, signal),
    }),
    "documents/open": async ({ document, knownVersion, purpose }, signal) => {
      const { directory } = this.launched();
      const options = { knownVersion, purpose, signal };
      const content = await this.documents().open(document, options);
      return toWireContent(content, directory, signal);
    },
    "documents/search": async ({ terms, limit }, signal) => {
      const documents = this.documents();
      if (!documents.search) throw new MethodNotFound();
      return { remoteIds: await documents.search(terms, limit, signal) };
    },

    "messages/listConversations": ({ cursor }, signal) => {
      const messages = this.messages();
      return this.pages.next(
        cursor,
        (stop) => itemPages(messages.listConversations(stop)),
        { items: [] },
        signal,
      );
    },
    "messages/poll": ({ from, to, cursor }, signal) => {
      const messages = this.messages();
      return this.pages.next(
        cursor,
        (stop) => messagePages(messages.poll({ from, to }, stop)),
        { items: [], gaps: [] },
        signal,
      );
    },
    "messages/history": async (params, signal) => ({
      items: await this.messages().history(params, signal),
    }),
    "messages/refresh": async (params, signal) => ({
      items: await this.messages().refresh(params.messages, signal),
    }),
    /** 一直到 Mcode 取消才回应；提前结束说明平台不再推送。 */
    "messages/watch": async (_params, signal) => {
      const messages = this.messages();
      if (!messages.watch) throw new MethodNotFound();
      const handlers = {
        onActivity: () => this.peer.notify("messages/activity", {}),
        onState: (state: "live" | "reconnecting") => this.peer.notify("messages/state", { state }),
      };
      await messages.watch(handlers, signal);
      return {};
    },
    "messages/send": (params, signal) => this.messages().send(params, signal),
    "messages/confirmSend": async ({ receipt }, signal) => {
      const messages = this.messages();
      if (!messages.confirmSend) throw new MethodNotFound();
      return messages.confirmSend(receipt, signal);
    },
  };

  private launched(): InitializeParams {
    if (!this.launch) throw new ConnectorError("invalid-request");
    return this.launch;
  }

  private account(): ConnectorSession {
    if (this.launched().mode !== "account") throw new ConnectorError("invalid-request");
    this.session ??= this.definition.open({
      ...this.context(this.ending.signal),
      secrets: this.secrets,
      reportGrants: (states) => this.peer.notify("grants/report", { states }),
    });
    return this.session;
  }

  private documents(): ConnectorDocuments {
    const { documents } = this.account();
    if (!documents) throw new MethodNotFound();
    return documents;
  }

  private messages(): ConnectorMessages {
    const { messages } = this.account();
    if (!messages) throw new MethodNotFound();
    return messages;
  }

  private context(signal: AbortSignal): ConnectorContext {
    const { appVersion, directory } = this.launched();
    return {
      appVersion,
      directory,
      signal,
      logger: createLogger(this.peer),
      fetch: async (input, init) => {
        signal.throwIfAborted();
        this.usage.count();
        const own = init?.signal ?? (input instanceof Request ? input.signal : null);
        return fetch(input, { ...init, signal: own ? AbortSignal.any([own, signal]) : signal });
      },
    };
  }

  private prompter(signal: AbortSignal): ConnectorPrompter {
    const ask = <M extends keyof ConnectorToHost>(
      method: M,
      params: Parameters<ConnectorToHost[M]>[0],
    ) => {
      const answer = this.peer.request<ReturnType<ConnectorToHost[M]>>(method, params, signal);
      // 作者忘了 await 时，失败不能变成未处理的异常让进程崩掉。
      void answer.catch(() => undefined);
      return answer;
    };
    return {
      scan: async (step) => void (await ask("prompt/scan", step)),
      prepareCallback: () => ask("prompt/prepareCallback", {}),
      browser: (step) => ask("prompt/browser", step),
      form: async (step) => (await ask("prompt/form", step)).values,
      confirm: async (step) => void (await ask("prompt/confirm", step)),
      working: async () => void (await ask("prompt/working", {})),
    };
  }
}

async function* itemPages<T>(
  batches: AsyncIterable<readonly T[]>,
): AsyncGenerator<{ items: T[] }, void, undefined> {
  for await (const batch of batches) for (const items of split(batch)) yield { items };
}

async function* messagePages(
  batches: ReturnType<ConnectorMessages["poll"]>,
): AsyncGenerator<{ items: unknown[]; gaps: unknown[] }, void, undefined> {
  for await (const batch of batches) {
    for (const items of split(batch.messages)) yield { items, gaps: [] };
    for (const gaps of split(batch.gaps)) yield { items: [], gaps };
  }
}
