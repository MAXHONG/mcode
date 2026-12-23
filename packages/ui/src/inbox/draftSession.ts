import { INBOX_LIMITS, type InboxIssue, type InboxIssueCode } from "@mcode/shared";

const SAVE_DELAY_MS = 800;
const RETRY_MS = 5_000;
/** 别处改过，或草稿已经删掉、发出去了。 */
const STALE_CODES: ReadonlySet<InboxIssueCode> = new Set([
  "conflict",
  "draft-changed",
  "not-found",
]);

/** 服务里存着的草稿；draftId 为 null 表示还没有。 */
export interface StoredDraft {
  draftId: string | null;
  revision: number;
  text: string;
}

export const NO_DRAFT: StoredDraft = { draftId: null, revision: 0, text: "" };

export interface DraftSnapshot {
  text: string;
  /** 改了还没有存下来。 */
  dirty: boolean;
  saving: boolean;
  /** 没有存下来的原因。 */
  issue: InboxIssue | null;
  /** 编辑期间别处存了另一份。这时不再自动保存，由用户选留哪一份。 */
  conflict: StoredDraft | null;
}

export interface DraftBackend {
  /** 保存并返回服务里的最新草稿；text 为空时删除草稿。 */
  save(base: StoredDraft, text: string): Promise<StoredDraft>;
  /** 没有存下来的原因；retry 表示断线等说不清的情况，稍后再试。 */
  explain(error: unknown): { issue: InboxIssue; retry: boolean };
  /** 版本对不上，重新读取事项；读到后会调用 sync。 */
  reload(): void;
}

export interface DraftSession {
  getSnapshot(): DraftSnapshot;
  subscribe(listener: () => void): () => void;
  /** 界面挂上或换了连接时更新，返回卸载。还没存下来的文字会留着继续存。 */
  attach(backend: DraftBackend): () => void;
  /** 读到服务里的草稿时调用。 */
  sync(stored: StoredDraft): void;
  edit(text: string): void;
  /** 立即保存。服务里的和屏幕上的一致时返回它，没有存下来时返回 null。 */
  flush(): Promise<StoredDraft | null>;
  resolve(keep: "mine" | "theirs"): void;
}

const sessions = new Map<string, DraftSession>();

/** 每个事项一份。切到别的事项、别的页面时没存下来的文字还在这里。 */
export function draftSessionOf(itemId: string): DraftSession {
  const existing = sessions.get(itemId);
  if (existing) return existing;
  const session: DraftSession = createDraftSession((idle) => {
    if (idle) sessions.delete(itemId);
    else sessions.set(itemId, session);
  });
  sessions.set(itemId, session);
  return session;
}

/** onIdle(true)：没有界面在用，也没有要保存的内容，可以丢掉；重新用起来时为 false。 */
export function createDraftSession(onIdle: (idle: boolean) => void): DraftSession {
  let base = NO_DRAFT;
  let synced = false;
  let text = "";
  let issue: InboxIssue | null = null;
  let conflict: StoredDraft | null = null;
  let backend: DraftBackend | null = null;
  let attached = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 正在保存的文字，以及它的结果。 */
  let writing: { text: string; done: Promise<void> } | null = null;
  const listeners = new Set<() => void>();

  const isDirty = () => text !== base.text;
  const settle = () => {
    if (attached === 0 && !isDirty() && !writing) onIdle(true);
  };
  const take = (): DraftSnapshot => ({
    text,
    dirty: isDirty(),
    saving: writing !== null,
    issue,
    conflict,
  });
  let snapshot = take();
  const changed = () => {
    snapshot = take();
    for (const listener of listeners) listener();
    settle();
  };

  const schedule = (delay: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void write();
    }, delay);
  };

  const write = async (): Promise<void> => {
    if (writing) return writing.done;
    if (!backend || !isDirty() || conflict) return;
    if (text.length > INBOX_LIMITS.maxSendChars) {
      issue = { code: "text-too-long" };
      changed();
      return;
    }
    const current = backend;
    const from = base;
    const sent = text;
    const save = async () => {
      let retry = false;
      let stale = false;
      try {
        base = await current.save(from, sent);
        issue = null;
      } catch (error) {
        const reason = current.explain(error);
        issue = reason.issue;
        retry = reason.retry;
        stale = STALE_CODES.has(reason.issue.code);
      }
      writing = null;
      if (stale && base !== from) {
        // 保存期间 sync 已经换成了更新的版本，接着它再存一次。
        issue = null;
        schedule(SAVE_DELAY_MS);
      }
      // 版本对不上时停下来，等重新读到草稿，由 sync 判断是不是冲突。
      else if (stale) current.reload();
      else if (retry) schedule(RETRY_MS);
      else if (!issue && isDirty()) schedule(SAVE_DELAY_MS);
      changed();
    };
    const done = save();
    writing = { text: sent, done };
    changed();
    return done;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attach(next) {
      backend = next;
      attached++;
      onIdle(false);
      if (synced && isDirty() && !conflict) schedule(SAVE_DELAY_MS);
      return () => {
        attached--;
        // 离开时马上存，不等停顿；存完之后没有人用就丢掉。
        void write();
        settle();
      };
    },
    sync(stored) {
      const known = stored.draftId === base.draftId && stored.revision <= base.revision;
      if (synced && known) return;
      const mine = !synced || !isDirty();
      synced = true;
      // 别处没有动文字、只是换了版本（例如 AI 刚开始写）时，用户写的接着存。
      // 自己刚存的那一版也可能先从广播后的重读里回来。
      const theirs = ![base.text, text, writing?.text].includes(stored.text);
      if (!mine && theirs) {
        conflict = stored;
        issue = null;
        changed();
        return;
      }
      base = stored;
      if (mine) text = stored.text;
      conflict = null;
      issue = null;
      changed();
      void write();
    },
    edit(next) {
      text = next;
      if (issue?.code === "text-too-long") issue = null;
      if (isDirty() && !conflict) schedule(SAVE_DELAY_MS);
      changed();
    },
    async flush() {
      if (timer) clearTimeout(timer);
      timer = null;
      // 保存期间又改了字，要再存一次。
      for (let round = 0; round < 3 && isDirty() && !conflict; round++) {
        await write();
        if (issue) break;
      }
      return isDirty() || conflict ? null : base;
    },
    resolve(keep) {
      if (!conflict) return;
      base = conflict;
      conflict = null;
      if (keep === "theirs") text = base.text;
      changed();
      void write();
    },
  };
}
