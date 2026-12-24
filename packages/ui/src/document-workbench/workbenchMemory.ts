import { useCallback } from "react";
import type { AssistantCard, AssistantSendInput } from "@mcode/shared";
import { createPageMemory } from "@/panel-kit/index.js";
import type { UseRememberOpenedDocument } from "./contract.js";

/** 用户另外点名的一篇，来自文档列表。 */
export interface WorkbenchMention {
  libraryId: string;
  title: string;
}

/** 没有得到回答的一次发送：内容没变时再发要用同一个编号，不会变成两句话。 */
export interface SendAttempt {
  requestId: string;
  threadId: string | null;
  text: string;
  documents: AssistantSendInput["documents"];
}

export type RailGrouping = "updated" | "type" | "department";

interface WorkbenchMemory {
  /** null 是一段新的对话；undefined 是还没有选过，打开时看有没有没做完的。 */
  thread: string | null | undefined;
  /** 上面那段对话是打开哪个网址时选的，换到别的文档要重新选。 */
  threadUrl: string | null;
  /** 每段对话各有一份没发出去的话。 */
  drafts: Readonly<Record<string, string>>;
  mentions: Readonly<Record<string, readonly WorkbenchMention[]>>;
  /** 用户点过要不要处理网页里的这一篇。换了网页、换了对话就不算数。 */
  pageChoice: { url: string; use: boolean } | null;
  /** 单独打勾的项，按 cardKeyOf 记：计划一变、换一张卡片都要重新勾。 */
  ticks: Readonly<Record<string, readonly string[]>>;
  attempt: SendAttempt | null;
  search: string;
  grouping: RailGrouping;
  /** 网页版最后打开的那一篇。 */
  openedUrl: string | null;
}

/** 列表和会话摆在两个地方，当前对话和正在写的话由这里共享，不经过外框，也不写进磁盘。 */
export const useWorkbenchMemory = createPageMemory<WorkbenchMemory>();

export const useRememberOpenedDocument: UseRememberOpenedDocument = () =>
  useWorkbenchMemory("openedUrl", null)[1];

const NEW_THREAD = "new";
const NOTHING = {};
const NO_IDS: readonly string[] = [];
const NO_MENTIONS: readonly WorkbenchMention[] = [];

type PerThread = "drafts" | "mentions";

/** 当前对话自己的那一份。 */
function usePerThread<Key extends PerThread>(key: Key, threadId: string | null) {
  const [all, setAll] = useWorkbenchMemory(key, NOTHING as WorkbenchMemory[Key]);
  const own = threadId ?? NEW_THREAD;
  const set = useCallback(
    (value: WorkbenchMemory[Key][string] | null) =>
      setAll((previous) => {
        const next: Record<string, unknown> = { ...previous };
        if (value === null) delete next[own];
        else next[own] = value;
        return next as WorkbenchMemory[Key];
      }),
    [own, setAll],
  );
  return [all[own] as WorkbenchMemory[Key][string] | undefined, set] as const;
}

export function useDraft(threadId: string | null) {
  const [draft, set] = usePerThread("drafts", threadId);
  const setDraft = useCallback((text: string) => set(text || null), [set]);
  return [draft ?? "", setDraft] as const;
}

export function useMentions(threadId: string | null) {
  const [mentions, set] = usePerThread("mentions", threadId);
  const setMentions = useCallback(
    (next: readonly WorkbenchMention[]) => set(next.length > 0 ? next : null),
    [set],
  );
  return [mentions ?? NO_MENTIONS, setMentions] as const;
}

/** 两张卡片的内容可能一模一样，digest 也就相同，例如点过“不退了”再点一次整篇退回，所以要连着编号。 */
export function cardKeyOf(card: AssistantCard): string {
  return `${card.id}:${card.digest}`;
}

export function useTicks(card: AssistantCard | null) {
  const [all, setAll] = useWorkbenchMemory("ticks", NOTHING);
  const key = card ? cardKeyOf(card) : "";
  const ticked = all[key] ?? NO_IDS;
  const toggle = useCallback(
    (id: string, on: boolean) =>
      setAll((previous) => {
        const others = (previous[key] ?? NO_IDS).filter((item) => item !== id);
        return { ...previous, [key]: on ? [...others, id] : others };
      }),
    [key, setAll],
  );
  return [ticked, toggle] as const;
}
