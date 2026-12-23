import {
  type AgentAskInput,
  type AgentCandidate,
  type AgentQuestion,
  ConnectorError,
  InboxError,
  type InboxSend,
  type InboxSettings,
  plainLabel,
} from "@mcode/shared";
import type {
  ConnectorMessaging,
  MessagingAccountRef,
  RemoteAgent,
} from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { untilAborted } from "./abort.js";
import { requireSending } from "./accountState.js";
import { AgentChecks } from "./agentChecks.js";
import {
  agentIdSchema,
  agentSearchSchema,
  askSchema,
  checkSchema,
  contactIdSchema,
  listQuestionsSchema,
  resolveQuestionSchema,
} from "./agentInputs.js";
import {
  addedAgents,
  claimCheck,
  deleteContact,
  insertQuestion,
  listContacts,
  listQuestions,
  readQuestion,
  releaseAllChecks,
  releaseCheck,
  renewCheck,
  requireContact,
  requireIdle,
  requireQuestion,
  saveContact,
} from "./agentStore.js";
import type { IInboxAgentsService } from "./agentsContract.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { failureFields, toPublicError } from "./failure.js";
import { parseInput } from "./inputSchemas.js";
import type { JsonReader } from "./jsonColumns.js";
import type { MessageSender } from "./sender.js";
import { readSettings } from "./settingsStore.js";
import { CLOCK_ERROR_MS, type InboxTimings } from "./timings.js";

const SEARCH_TIMEOUT_MS = 30_000;
/** 提问之前先看一眼它最后一条回复；看不到时不耽误发送。 */
const BASELINE_TIMEOUT_MS = 8_000;
/** 记住最近搜到的这么多个。 */
const MAX_FOUND = 500;
const MAX_NAME_CHARS = 200;
/** 别的进程在查时，它的广播到不了这边的窗口，隔这么久让界面重新读一次。 */
const ELSEWHERE_REFRESH_MS = 8_000;

interface AgentChatsDependencies {
  database: InboxDatabase;
  messaging: ConnectorMessaging;
  sender: Pick<MessageSender, "sendText" | "resolve">;
  notifier: ChangeNotifier;
  json: JsonReader;
  logger: ServiceLogger;
  timings: InboxTimings;
}

/** 向公司里的机器人提问（实验）：以本人名义发一条消息，再把它的回复读回来。 */
export class AgentChats {
  readonly service: IInboxAgentsService;
  private readonly checks: AgentChecks;
  /** 搜索给出来的。添加时只认这里有的，界面不能让服务去联系任意一个编号。 */
  private readonly found = new Map<string, RemoteAgent>();
  /** 正在发出去的问题。连点两次时同一个编号会有两项。 */
  private readonly asking = new Map<Promise<void>, string>();
  private readonly closing = new AbortController();
  private elsewhereTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: AgentChatsDependencies) {
    this.checks = new AgentChecks(deps);
    const { json } = deps;
    this.service = {
      searchAgents: (input) =>
        this.run("search-agents", () => {
          const { accountId, query } = parseInput(agentSearchSchema, input);
          return this.search(accountId, query);
        }),
      listContacts: () => this.run("list-agents", () => this.read(listContacts)),
      addContact: (input) =>
        this.run("add-agent", async () => {
          const { accountId, agentId } = parseInput(agentIdSchema, input);
          const agent = this.found.get(keyOf(accountId, agentId));
          if (!agent) throw new InboxError("not-found");
          return this.change((db, now) => saveContact(db, accountId, agent, now));
        }),
      removeContact: (input) =>
        this.run("remove-agent", () => {
          const { contactId } = parseInput(contactIdSchema, input);
          return this.change((db) => deleteContact(db, contactId));
        }),
      listQuestions: (input) =>
        this.run("list-questions", async () => {
          const query = parseInput(listQuestionsSchema, input);
          const page = await this.read((db) => listQuestions(db, query, json, Date.now()));
          this.followElsewhere(page.items);
          return page;
        }),
      ask: (input) => this.run("ask-agent", () => this.ask(parseInput(askSchema, input))),
      check: (input) =>
        this.run("check-agent", async () => {
          const { questionId, active } = parseInput(checkSchema, input);
          if (active) await this.checkAgain(questionId);
          else await this.stopChecking(questionId);
          return this.question(questionId);
        }),
      resolveSend: (input) =>
        this.run("resolve-question", async () => {
          const { questionId, delivered } = parseInput(resolveQuestionSchema, input);
          await this.read((db) => requireQuestion(db, questionId));
          await this.deps.sender.resolve({ requestId: questionId, delivered });
          const question = await this.question(questionId);
          if (question.state !== "waiting" || question.checking) return question;
          await this.checkAgain(questionId);
          return this.question(questionId);
        }),
    };
  }

  /** 设置改了，在同一个写事务里：关掉之后不再请求平台，别的进程也会停下。 */
  settingsChanged(db: InboxDb, before: InboxSettings, after: InboxSettings): void {
    if (before.agentChats && !after.agentChats) releaseAllChecks(db);
  }

  /** 正在发送的由 sender 决定等多久。 */
  async close(): Promise<void> {
    this.closing.abort(new ConnectorError("interrupted"));
    if (this.elsewhereTimer) clearTimeout(this.elsewhereTimer);
    await Promise.all(this.asking.keys());
    await this.checks.close();
  }

  private async search(
    accountId: string,
    query: string,
  ): Promise<{ items: AgentCandidate[]; more: boolean }> {
    const account = await this.usableAccount(accountId);
    const page = await this.limited(SEARCH_TIMEOUT_MS, (signal) =>
      this.deps.messaging.searchAgents(account, query, signal),
    );
    const items = page.items.map((agent) => ({
      ...agent,
      name: plainLabel(agent.name, MAX_NAME_CHARS),
    }));
    for (const agent of items) {
      const key = keyOf(accountId, agent.id);
      this.found.delete(key);
      this.found.set(key, agent);
    }
    for (const key of this.found.keys()) {
      if (this.found.size <= MAX_FOUND) break;
      this.found.delete(key);
    }
    const added = await this.read((db) => addedAgents(db, accountId));
    return {
      more: page.more,
      items: items.map(({ id, name, code }) => ({ agentId: id, name, code, added: added.has(id) })),
    };
  }

  private async ask({ requestId, contactId, text }: AgentAskInput): Promise<AgentQuestion> {
    const { sender } = this.deps;
    // 从点确认那一刻算起：下面先读一次平台，电脑可能就在这时休眠。
    const startedAt = Date.now();
    const { known, contact } = await this.read((db) => {
      const row = requireContact(db, contactId);
      const existing = this.find(db, requestId);
      if (!existing) requireIdle(db, contactId, Date.now());
      return { known: existing, contact: row };
    });
    if (known) return replay(known, contactId);
    const account = await this.usableAccount(contact.account_id);
    const repliesAfter = await this.lastReplyAt(account, contact.agent_id);

    let admitted = false;
    const admission = Promise.withResolvers<void>();
    const sending = sender.sendText({
      kind: "agent",
      requestId,
      account,
      agentId: contact.agent_id,
      text,
      startedAt,
      admit: (db, now) => {
        requireEnabled(db);
        requireContact(db, contactId);
        requireIdle(db, contactId, now);
        const { holder } = this.checks;
        const question = { id: requestId, contactId, text, repliesAfter, holder };
        const idempotencyKey = insertQuestion(db, question, now);
        admitted = true;
        admission.resolve();
        return idempotencyKey;
      },
    });
    const done = sending
      .then(
        (send) => (admitted ? this.followSent(requestId, send) : undefined),
        // 还没有登记的由下面抛给界面；登记之后的，到时间会显示成“不确定”。
        (error: unknown) => (admitted ? this.logFailure(requestId, error) : undefined),
      )
      .catch((error: unknown) => this.logFailure(requestId, error))
      .finally(() => this.asking.delete(done));
    this.asking.set(done, requestId);
    // 登记好就返回，不等平台；同一个 requestId 已经用过时不会登记。
    await Promise.race([admission.promise, sending]);
    const question = await this.read((db) => this.find(db, requestId));
    if (!question) throw new InboxError("conflict");
    return replay(question, contactId);
  }

  /** 发出去了就开始等回复。期间点了停止、关掉了功能或正在退出时不查。 */
  private async followSent(questionId: string, send: InboxSend): Promise<void> {
    const { database, notifier } = this.deps;
    const { holder } = this.checks;
    const follow = send.status === "sent" && !this.closing.signal.aborted;
    const held = await database.write((db) => {
      if (follow) return renewCheck(db, questionId, holder, Date.now()) !== null;
      releaseCheck(db, questionId, holder);
      return false;
    }, false);
    if (held) this.checks.start(questionId, { immediately: false });
    notifier.changed();
  }

  private async checkAgain(questionId: string): Promise<void> {
    const claimed = await this.change((db, now) =>
      claimCheck(db, questionId, this.checks.holder, now),
    );
    if (claimed) this.checks.start(questionId, { immediately: true });
  }

  private async stopChecking(questionId: string): Promise<void> {
    await this.change((db) => {
      requireQuestion(db, questionId);
      releaseCheck(db, questionId, null);
    });
    this.checks.stop(questionId);
  }

  /**
   * 提问之前它最后一条回复的时间，用平台的时钟：之后的才是这次的回复。不能直接用本机的时间，
   * 电脑的钟快几秒就会漏掉回得快的，慢了又会把以前的算进来。读不到时只好用本机的。
   */
  private async lastReplyAt(account: MessagingAccountRef, agentId: string): Promise<number> {
    const now = Date.now();
    const since = now - CLOCK_ERROR_MS;
    try {
      const replies = await this.limited(BASELINE_TIMEOUT_MS, (signal) =>
        this.deps.messaging.agentReplies(account, { agentId, after: since }, signal),
      );
      return replies.reduce((latest, { sentAt }) => Math.max(latest, sentAt), since);
    } catch (error) {
      this.closing.signal.throwIfAborted();
      this.deps.logger.warn(undefined, "inbox agent replies not read before asking", {
        account: account.accountId,
        ...failureFields(error),
      });
      return now - 1;
    }
  }

  private async usableAccount(accountId: string): Promise<MessagingAccountRef> {
    const account = await requireSending(this.deps.messaging, accountId);
    if (!account.agents) throw new InboxError("send-unavailable");
    return { connector: account.connector, accountId };
  }

  private async limited<T>(ms: number, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const timeout = AbortSignal.timeout(ms);
    const either = AbortSignal.any([this.closing.signal, timeout]);
    try {
      return await untilAborted(request(either), either);
    } catch (error) {
      if (timeout.aborted) throw new ConnectorError("platform-failed");
      throw error;
    }
  }

  private followElsewhere(questions: readonly AgentQuestion[]): void {
    const asking = new Set(this.asking.values());
    const elsewhere = questions.some(
      ({ id, state, checking }) =>
        (checking || state === "sending") && !this.checks.has(id) && !asking.has(id),
    );
    if (!elsewhere || this.elsewhereTimer || this.closing.signal.aborted) return;
    this.elsewhereTimer = setTimeout(() => {
      this.elsewhereTimer = null;
      this.deps.notifier.changed();
    }, ELSEWHERE_REFRESH_MS);
    this.elsewhereTimer.unref();
  }

  private find(db: InboxDb, questionId: string): AgentQuestion | null {
    return readQuestion(db, questionId, this.deps.json, Date.now());
  }

  private async question(questionId: string): Promise<AgentQuestion> {
    const question = await this.read((db) => this.find(db, questionId));
    if (!question) throw new InboxError("not-found");
    return question;
  }

  /** 设置里没有开启时全部拒绝；库还没有建时也就没有开启过。 */
  private async read<T>(task: (db: InboxDb) => T): Promise<T> {
    const result = await this.deps.database.read((db) => {
      requireEnabled(db);
      return { value: task(db) };
    }, null);
    if (!result) throw new InboxError("conflict");
    return result.value;
  }

  private async change<T>(task: (db: InboxDb, now: number) => T): Promise<T> {
    const result = await this.deps.database.write((db) => {
      requireEnabled(db);
      return { value: task(db, Date.now()) };
    }, null);
    if (!result) throw new InboxError("conflict");
    this.deps.notifier.changed();
    return result.value;
  }

  private async run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      await this.read(() => undefined);
      return await task();
    } catch (error) {
      throw toPublicError(error, operation, this.deps.logger);
    }
  }

  private logFailure(questionId: string, error: unknown): void {
    this.deps.logger.warn(undefined, "inbox question not followed", {
      question: questionId,
      ...failureFields(error),
    });
  }
}

function requireEnabled(db: InboxDb): void {
  if (!readSettings(db).agentChats) throw new InboxError("conflict");
}

/** 同一个 requestId 用在别的智能体上，说明调用方弄错了。 */
function replay(question: AgentQuestion, contactId: string): AgentQuestion {
  if (question.contactId !== contactId) throw new InboxError("conflict");
  return question;
}

function keyOf(accountId: string, agentId: string): string {
  return `${accountId}\n${agentId}`;
}
