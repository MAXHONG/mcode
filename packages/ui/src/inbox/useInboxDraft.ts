import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { IInboxService } from "@mcode/services";
import type { InboxItem } from "@mcode/shared";
import {
  draftSessionOf,
  NO_DRAFT,
  type DraftBackend,
  type DraftSession,
  type DraftSnapshot,
  type StoredDraft,
} from "./draftSession.js";
import { knownInboxIssue, reportInboxFailure } from "./inboxErrors.js";

export function storedDraft(item: InboxItem): StoredDraft {
  const draft = item.draftDetail;
  return draft ? { draftId: draft.id, revision: draft.revision, text: draft.text } : NO_DRAFT;
}

/** 把一个事项的草稿接到界面上：自动保存、离开时保存、别处改过时停下来。 */
export function useInboxDraft({
  service,
  item,
  onItem,
  refresh,
}: {
  service: IInboxService;
  item: InboxItem;
  /** 保存后服务返回的最新事项。 */
  onItem: (item: InboxItem) => void;
  refresh: () => void;
}): { session: DraftSession; snapshot: DraftSnapshot } {
  const itemId = item.id;
  const session = useMemo(() => draftSessionOf(itemId), [itemId]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const latest = useRef({ onItem, refresh });
  latest.current = { onItem, refresh };

  const stored = storedDraft(item);
  const { draftId, revision, text } = stored;
  useLayoutEffect(() => {
    session.sync({ draftId, revision, text });
  }, [draftId, revision, session, text]);

  useEffect(() => {
    const backend: DraftBackend = {
      save: async (base, next) => {
        const empty = next.trim().length === 0;
        // 还没有草稿时，只打了空格不用存。
        if (empty && !base.draftId) return { ...base, text: next };
        const saved = await service.editDraft(
          empty && base.draftId
            ? { itemId, kind: "discard", draftId: base.draftId }
            : { itemId, kind: "save", draftId: base.draftId, revision: base.revision, text: next },
        );
        latest.current.onItem(saved);
        return storedDraft(saved);
      },
      explain: (error) => ({
        issue: reportInboxFailure("draft-save", error),
        // 服务明确拒绝的不重试；断线、超时和内部错误稍后再试。
        retry: (knownInboxIssue(error)?.code ?? "internal") === "internal",
      }),
      reload: () => latest.current.refresh(),
    };
    const detach = session.attach(backend);
    // 手机切到后台后页面可能不再回来。
    const saveWhenHidden = () => {
      if (document.visibilityState === "hidden") void session.flush();
    };
    document.addEventListener("visibilitychange", saveWhenHidden);
    return () => {
      document.removeEventListener("visibilitychange", saveWhenHidden);
      detach();
    };
  }, [itemId, service, session]);

  return { session, snapshot };
}
