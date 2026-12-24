import {
  type AssistantDecision,
  type AssistantSendInput,
  type AssistantTask,
  ConnectorError,
} from "@mcode/shared";
import { isConsented } from "./consent.js";
import type { AssistantDb } from "./database.js";
import { beginUndo, decide, type Decided, isRepeated, lockAll, startWork } from "./decisions.js";
import { addNamed, canRestore, type DocumentRow, listDocuments } from "./documentStore.js";
import { postRestoreCard } from "./extraCards.js";
import {
  listChanges,
  listItemChanges,
  listSteps,
  skipReady,
  undoableSteps,
} from "./ledgerStore.js";
import { hasAccounts, pageKey, registeredIn } from "./pageAccounts.js";
import type { AssistantParts } from "./parts.js";
import { currentCard, findCard, listItems, voidCards, voidItems } from "./planStore.js";
import { rememberedAccount } from "./settingsStore.js";
import { bookGivenUp } from "./stepBooking.js";
import type { TaskRunner } from "./taskRunner.js";
import { cardToKeep, closeCard, type Named, taskToResume, taskToTalk } from "./talk.js";
import { hasAbandoned, requireTask, stopAbandoned, type TaskRow, updateTask } from "./taskStore.js";
import { toTaskView } from "./taskView.js";
import {
  addMessage,
  digestOf,
  findThread,
  insertThread,
  rememberRequest,
  repeatedRequest,
} from "./threadStore.js";
import { chosenToUndo, isUndoable, passOver } from "./undoChoice.js";

/** 查有没有别人改过最多等这么久，查不到就写“可能有”。 */
const CHECK_TIMEOUT_MS = 15_000;

/** 用户能对任务做的事。都先写进库再开始，所以换一个窗口、换一个进程看到的都一样。 */
export class TaskActions {
  constructor(
    private readonly parts: AssistantParts,
    private readonly runner: TaskRunner,
  ) {}

  async send(input: AssistantSendInput): Promise<AssistantTask> {
    const { database, editing, gateway } = this.parts;
    const digest = digestOf([input.threadId, input.text, input.documents]);
    const known = await database.read((db) => repeatedRequest(db, input.requestId, digest), null);
    if (known) return this.view(known);
    // 没有指定模型时在这里就抛错，什么都不存。
    const { ref: model } = await gateway.describe("assist");
    if (!(await hasAccounts(editing))) throw new ConnectorError("signed-out");
    const named = await this.namedFrom(input.documents);
    await this.stopAbandoned();
    const { taskId, isClaimed } = await database.create((db) => {
      const repeated = repeatedRequest(db, input.requestId, digest);
      if (repeated) return { taskId: repeated, isClaimed: false };
      const now = Date.now();
      const { threadId } = input;
      if (threadId && !findThread(db, threadId)) throw new ConnectorError("not-found");
      const stopped = threadId && taskToResume(db, threadId, input.text, named);
      const answered = stopped
        ? stopped.id
        : threadId && cardToKeep(db, threadId, input.text, named);
      if (threadId && answered) {
        const message = { threadId, taskId: answered, role: "user" as const };
        addMessage(db, { ...message, text: input.text, isHandled: true }, now);
        rememberRequest(db, { id: input.requestId, taskId: answered, digest }, now);
        return { taskId: answered, isClaimed: stopped ? this.goOn(db, stopped, now) : false };
      }
      const thread = threadId ?? insertThread(db, input.text, now);
      const task = taskToTalk(db, thread, model, named, now);
      addNamed(db, task, named);
      addMessage(db, { threadId: thread, taskId: task, role: "user", text: input.text }, now);
      rememberRequest(db, { id: input.requestId, taskId: task, digest }, now);
      return { taskId: task, isClaimed: this.runner.claim(db, task, now) };
    });
    return this.begin(taskId, isClaimed);
  }

  async decide({ taskId, cardId, digest, accepted }: AssistantDecision): Promise<AssistantTask> {
    const accounts = await this.parts.editing.accounts();
    await this.stopAbandoned();
    const { result, isClaimed } = await this.write((db) => {
      const now = Date.now();
      const task = requireTask(db, taskId);
      const card = findCard(db, taskId, cardId);
      if (!card || card.digest !== digest) throw new ConnectorError("conflict");
      if (isRepeated(card, accepted)) return { result: null, isClaimed: false };
      if (task.state !== "waiting" || currentCard(db, taskId)?.id !== cardId)
        throw new ConnectorError("conflict");
      const next: Decided = decide({ db, task, card, accepted, accounts, now });
      return { result: next, isClaimed: next === "work" && this.runner.claim(db, taskId, now) };
    });
    // 补充询问都不勾时，任务就在这里结束，没有进程接着做。
    if (result === "over") void this.runner.refreshLibrary(taskId);
    return this.begin(taskId, isClaimed);
  }

  async stop({ taskId }: { taskId: string }): Promise<AssistantTask> {
    await this.stopAbandoned();
    await this.write((db) => {
      const now = Date.now();
      const task = requireTask(db, taskId);
      if (task.state === "waiting") closeCard(db, task, now);
      else if (task.state === "reading" || task.state === "running")
        updateTask(db, taskId, { stop_requested: 1 }, now);
    });
    this.runner.stop(taskId);
    return this.begin(taskId, false);
  }

  async resume({ taskId }: { taskId: string }): Promise<AssistantTask> {
    await this.stopAbandoned();
    const isClaimed = await this.write((db) => {
      const task = requireTask(db, taskId);
      if (task.state !== "stopped") throw new ConnectorError("conflict");
      return this.goOn(db, task, Date.now());
    });
    return this.begin(taskId, isClaimed);
  }

  /** 从停住的地方接着做。返回由不由这个进程做。 */
  private goOn(db: AssistantDb, task: TaskRow, now: number): boolean {
    const { id: taskId } = task;
    const again = { finished_at: null, rounds: 0, worked_ms: 0 };
    if (task.undoing) {
      lockAll(db, taskId, documentsWith(db, taskId, ["applied", "sending"]));
      updateTask(db, taskId, { ...again, state: "running", stop: null, running_at: now }, now);
    } else if (task.talking === 0 && canContinue(db, taskId, now)) {
      startWork(db, task, listDocuments(db, taskId), now);
      updateTask(db, taskId, again, now);
    } else updateTask(db, taskId, { ...again, state: "reading" }, now);
    return this.runner.claim(db, taskId, now);
  }

  /** stop 写了 forGood。 */
  async finish(taskId: string): Promise<AssistantTask> {
    await this.stopAbandoned();
    await this.write((db) => {
      const now = Date.now();
      const task = requireTask(db, taskId);
      if (task.state === "done") return;
      if (task.state !== "stopped") throw new ConnectorError("conflict");
      for (const step of listSteps(db, taskId))
        if (step.state !== "settled") bookGivenUp(db, step, now);
      skipReady(db, taskId, "not-reached", now);
      voidCards(db, taskId);
      voidItems(db, taskId);
      updateTask(
        db,
        taskId,
        { state: "done", undoing: null, talking: 0, stop: null, finished_at: now },
        now,
      );
    });
    void this.runner.refreshLibrary(taskId);
    return this.begin(taskId, false);
  }

  async undo(input: {
    requestId: string;
    taskId: string;
    way: "values" | "version";
    changeIds?: string[];
  }): Promise<AssistantTask> {
    const { taskId, way, changeIds } = input;
    const digest = digestOf(["undo", taskId, way, changeIds]);
    await this.stopAbandoned();
    const others = way === "version" ? await this.othersSince(taskId) : null;
    const isClaimed = await this.write((db) => {
      if (repeatedRequest(db, input.requestId, digest)) return false;
      const now = Date.now();
      const task = requireTask(db, taskId);
      if (!canUndo(db, task, way, changeIds !== undefined)) throw new ConnectorError("conflict");
      rememberRequest(db, { id: input.requestId, taskId, digest }, now);
      if (others) {
        askRestore(db, task, others, now);
        return false;
      }
      const kept = undoableSteps(db, taskId);
      const chosen = changeIds ? chosenToUndo(db, taskId, changeIds, kept) : null;
      const documents = documentsToUndo(db, taskId, kept, chosen);
      beginUndo(db, task, { way: "values", isPartial: chosen !== null }, documents, now);
      if (chosen) passOver(db, taskId, chosen, task.undo_round + 1);
      return this.runner.claim(db, taskId, now);
    });
    return this.begin(taskId, isClaimed);
  }

  async view(taskId: string): Promise<AssistantTask> {
    const accounts = await this.parts.editing.accounts();
    const { claimStaleMs } = this.parts.timings;
    const context = { token: this.runner.token, accounts, claimStaleMs, now: Date.now() };
    return this.read((db) => toTaskView(db, requireTask(db, taskId), context));
  }

  /** 做到一半、心跳断了的改成停住，不自动接着写。 */
  async stopAbandoned(): Promise<void> {
    const { database, notifier, timings } = this.parts;
    const { claimStaleMs } = timings;
    const isNeeded = await database.read((db) => hasAbandoned(db, Date.now(), claimStaleMs), false);
    if (!isNeeded) return;
    await database.write((db) => stopAbandoned(db, Date.now(), claimStaleMs), undefined);
    notifier.changed();
  }

  /** 库已经写好：由这个进程接手的现在开始做。 */
  private async begin(taskId: string, isClaimed: boolean): Promise<AssistantTask> {
    if (isClaimed) this.runner.start(await this.read((db) => requireTask(db, taskId)));
    this.parts.notifier.changed();
    return this.view(taskId);
  }

  private async read<T>(run: (db: AssistantDb) => T): Promise<T> {
    const found = await this.parts.database.read<{ value: T } | null>(
      (db) => ({ value: run(db) }),
      null,
    );
    if (!found) throw new ConnectorError("not-found");
    return found.value;
  }

  private async write<T>(run: (db: AssistantDb) => T): Promise<T> {
    if (!(await this.parts.database.exists())) throw new ConnectorError("not-found");
    return this.parts.database.create(run);
  }

  private async namedFrom(documents: AssistantSendInput["documents"]): Promise<Named[]> {
    const { editing } = this.parts;
    const named: Named[] = [];
    for (const document of documents) {
      if ("libraryId" in document) {
        const { libraryId } = document;
        named.push({ url: null, library_id: libraryId, connector: null, account_id: null });
        continue;
      }
      const { url } = document;
      const page = editing.recognize(url);
      if (!page) throw new ConnectorError("invalid-request");
      const { connector, remoteId } = page;
      const accountId = await this.accountFor(url, connector, remoteId);
      named.push({ url, library_id: null, connector, account_id: accountId, remoteId });
    }
    return named;
  }

  /**
   * 网址要用哪个账号打开：用户选过的；没选过时，只有一个账号登录着，或资料库里只登记在一个账号名下，才算知道。
   * 要和 PageLookup 认得一样，否则网页写着能问、一问又发不出去。都退出登录时仍用唯一的那个：任务以 signed-out
   * 停住，重新登录后接着做；在这里拒绝的话，问的话就白打了。
   */
  private async accountFor(
    url: string,
    connector: string,
    remoteId: string | null,
  ): Promise<string> {
    const { editing, database, remoteIndex } = this.parts;
    const chosen = await database.read(
      (db) => rememberedAccount(db, connector, pageKey(url, remoteId)),
      null,
    );
    if (chosen) return chosen;
    const all = (await editing.accounts()).filter((account) => account.connector === connector);
    const signedIn = all.filter((account) => account.signedIn);
    const accounts = signedIn.length > 0 ? signedIn : all;
    const candidates =
      accounts.length > 1 && remoteId
        ? await registeredIn(remoteIndex, { connector, remoteId }, accounts)
        : accounts;
    const [only, ...others] = candidates;
    if (only && others.length === 0) return only.accountId;
    throw new ConnectorError(signedIn.length > 0 ? "invalid-request" : "signed-out");
  }

  /** 能整篇退回的几篇，存版本以后有没有别人改过；查不到为 null。 */
  private async othersSince(taskId: string): Promise<Map<number, boolean | null>> {
    const { editing } = this.parts;
    const documents = await this.read((db) => documentsToRestore(db, taskId));
    const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
    const found = await Promise.all(
      documents.map(async (row): Promise<[number, boolean | null]> => {
        const account = { connector: row.connector!, accountId: row.account_id! };
        const ref = { remoteId: row.remote_id!, remoteType: row.remote_type! };
        try {
          const since = await editing.changesSince(account, ref, row.version_id!, signal);
          return [row.number, since.others];
        } catch {
          return [row.number, null];
        }
      }),
    );
    return new Map(found);
  }
}

/**
 * 做完的、停住的都能退；等着用户的时候也能逐处退，AI 刚说过可以退，卡片不能挡着。退到一半的先接着退完，不能只挑几处。
 */
function canUndo(
  db: AssistantDb,
  task: TaskRow,
  way: "values" | "version",
  isPartial: boolean,
): boolean {
  if (task.state === "done") return true;
  if (task.state === "stopped") return !(isPartial && task.undoing);
  return (
    task.state === "waiting" && way === "values" && currentCard(db, task.id)?.kind !== "restore"
  );
}

/** 同意过、还没有过期的，从剩下的接着做；没有同意过或过期了的，重新出计划。 */
function canContinue(db: AssistantDb, taskId: string, now: number): boolean {
  const approved = listItems(db, taskId, "approved");
  return (
    approved.length > 0 &&
    approved.every(
      (item) => isConsented(item, now) || listItemChanges(db, item.id, "ready").length === 0,
    )
  );
}

function documentsWith(
  db: AssistantDb,
  taskId: string,
  states: ReadonlyArray<ReturnType<typeof listChanges>[number]["state"]>,
): DocumentRow[] {
  const touched = new Set(
    listChanges(db, taskId).flatMap(({ state, document }) =>
      states.includes(state) ? [document] : [],
    ),
  );
  return listDocuments(db, taskId).filter(({ number }) => touched.has(number));
}

/** 还能写回原值的几篇。停在正在写的，开始退以前会先核对，也算。 */
function documentsToUndo(
  db: AssistantDb,
  taskId: string,
  kept: ReadonlySet<string>,
  chosen: ReadonlySet<string> | null,
): DocumentRow[] {
  const numbers = new Set(
    listChanges(db, taskId).flatMap((change) => {
      const isNeeded = chosen
        ? chosen.has(change.id)
        : change.state === "sending" || isUndoable(change, kept);
      return isNeeded ? [change.document] : [];
    }),
  );
  if (numbers.size === 0) throw new ConnectorError("conflict");
  return listDocuments(db, taskId).filter(({ number }) => numbers.has(number));
}

const documentsToRestore = (db: AssistantDb, taskId: string) =>
  documentsWith(db, taskId, ["applied", "sending", "unknown"]).filter(canRestore);

function askRestore(
  db: AssistantDb,
  task: TaskRow,
  others: ReadonlyMap<number, boolean | null>,
  now: number,
): void {
  const documents = documentsToRestore(db, task.id);
  if (documents.length === 0) throw new ConnectorError("conflict");
  postRestoreCard(db, task.id, documents, { others, again: false }, now);
  updateTask(db, task.id, { state: "waiting", state_before_card: task.state }, now);
}
