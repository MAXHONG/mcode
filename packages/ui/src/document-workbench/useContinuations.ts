import { useRef } from "react";
import {
  ASSISTANT_LIMITS,
  type AssistantCard,
  type AssistantSendInput,
  type AssistantTask,
  type AssistantThread,
} from "@mcode/shared";
import type { ConnectorSignInRequest } from "@/connectors/index.js";
import { targetsOf } from "./PageStrip.js";
import { waitsForSignIn } from "./stoppedAccount.js";
import type { Composer } from "./useComposer.js";
import { useSignInThenContinue } from "./useSignInThenContinue.js";
import type { TaskActions } from "./useTaskActions.js";
import type { Ungranted } from "./useUngranted.js";
import { cardKeyOf } from "./workbenchMemory.js";
import { useWorkbenchText } from "./workbenchText.js";

/**
 * 登录、补授权以后各自接着做什么。用户在浏览器里点的时候，这里可能已经说了别的、点了“开始”或收起了卡片，
 * 所以真要替他接着做之前都按最新的对话再看一次，对不上就不动。
 */
export function useContinuations({
  thread,
  actions,
  composer,
  refresh,
}: {
  thread: AssistantThread | null;
  actions: TaskActions;
  composer: Composer;
  /** 登录或授权成功以后重读。 */
  refresh(): void;
}) {
  const { text, list, title: titleMark } = useWorkbenchText();
  const signIn = useSignInThenContinue(refresh);
  const latest = useRef(thread);
  latest.current = thread;
  const latestOf = ({ id }: AssistantTask) => latest.current?.tasks.find((now) => now.id === id);

  const grantCard = (item: AssistantTask, wanted: Extract<AssistantCard, { kind: "grant" }>) => {
    const { connector, accountId, grants } = wanted;
    signIn.open(
      { connectorId: connector, accountId, grants },
      {
        readsOnly: true,
        run: (missing) => {
          const accepted = grants.filter((id) => !missing.includes(id));
          const now = latestOf(item)?.card;
          if (accepted.length > 0 && now && cardKeyOf(now) === cardKeyOf(wanted))
            actions.decide(item, wanted, accepted);
        },
      },
    );
  };

  /** 点的时候只是读，等的时候变成了要改文档的，不替他开始。 */
  const resume = (item: AssistantTask) => {
    const now = latestOf(item);
    if (now?.state === "stopped" && now.progress.planned === item.progress.planned)
      actions.resume(now);
  };
  const grantAndResume = (item: AssistantTask, request: ConnectorSignInRequest) =>
    signIn.open(request, {
      readsOnly: onlyReads(item),
      run: (missing) => {
        if (missing.length === 0) resume(item);
      },
    });
  /** 会改文档的只重新登录，卡片上写明可以继续，由用户自己点。 */
  const signInAndResume = (item: AssistantTask, request: ConnectorSignInRequest) =>
    signIn.open(request, onlyReads(item) ? { readsOnly: true, run: () => resume(item) } : null);

  /** 网页那一行也有“重新登录”，和停住的卡片说的是同一次登录失效，点哪个都一样。 */
  const signInForPage = (task: AssistantTask | null, request: ConnectorSignInRequest) =>
    task && waitsForSignIn(task, request.connectorId)
      ? signInAndResume(task, request)
      : signIn.open(request);

  /** 授权好了替用户说一句接着读。资料库里找来的要重新点名，没有重新点名的几篇服务自己会接着用。 */
  const readUngranted = (item: Ungranted) => {
    const before = situationOf(thread);
    signIn.open(item.request, {
      readsOnly: true,
      run: (missing) => {
        if (item.request.grants?.every((id) => missing.includes(id))) return;
        // 计划已经开始做的，这一句会当成新的要求，把正在写的内容改掉。
        if (situationOf(latest.current) !== before) return;
        const titles = item.documents.map((document) => titleMark(document.title));
        void composer.send(text("grant.continue", { titles: list(titles) }), renamed(item, thread));
      },
    });
  };

  return { ...signIn, grantCard, grantAndResume, signInAndResume, signInForPage, readUngranted };
}

/** 还没有定下要改哪几处；退回也是改文档。 */
function onlyReads({ progress, undoing }: AssistantTask): boolean {
  return progress.planned === 0 && !undoing;
}

/** 说到哪一句、每件事做到哪一步、等着哪张卡片。 */
function situationOf(thread: AssistantThread | null): string {
  const tasks = thread?.tasks.map(({ id, state, undoing, card }) =>
    [id, state, undoing, card && cardKeyOf(card)].join(" "),
  );
  return [thread?.messages.at(-1)?.id, ...(tasks ?? [])].join("\n");
}

/** 都是点名过的几篇就不用再说一遍；有从资料库找来的，连同原来点名的一起说。 */
function renamed(
  { documents }: Ungranted,
  thread: AssistantThread | null,
): AssistantSendInput["documents"] {
  const found = documents.flatMap(({ role, libraryId }) =>
    role === "source" && libraryId ? [{ libraryId }] : [],
  );
  if (found.length === 0) return [];
  const named = targetsOf(thread?.tasks.at(-1) ?? null).flatMap(({ url }) =>
    url ? [{ url }] : [],
  );
  return [...named, ...found].slice(0, ASSISTANT_LIMITS.documents);
}
