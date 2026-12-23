import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { LibraryTurn } from "@mcode/shared";
import { TID_LIBRARY_THREAD } from "@mcode/shared/test-ids";
import { LibraryTurnView, type LibraryTurnActions } from "./LibraryTurnView.js";

const BOTTOM_TOLERANCE_PX = 24;
const TOP_GAP_PX = 16;

/**
 * 问答流。新内容出现时跟到底部；最新一轮比屏幕高时停在问题处，让用户从答案开头读起。
 * 只向下滚动，用户上翻后不再跟随，直到回到底部或有新问题。父组件以对话 id 作为 key。
 */
export function LibraryThread({
  turns,
  canAsk,
  actions,
}: {
  turns: readonly LibraryTurn[];
  canAsk: boolean;
  actions: LibraryTurnActions;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const previousTop = useRef(0);
  const lastTurnId = turns.at(-1)?.id;

  const follow = useCallback(() => {
    const view = scroller.current;
    const latest = content.current?.lastElementChild;
    if (!view || !(latest instanceof HTMLElement) || !following.current) return;
    const bottom = view.scrollHeight - view.clientHeight;
    const target = Math.min(bottom, latest.offsetTop - TOP_GAP_PX);
    if (target > view.scrollTop) view.scrollTop = target;
  }, []);

  useLayoutEffect(() => {
    following.current = true;
  }, [lastTurnId]);
  useLayoutEffect(follow, [follow, turns]);
  // 表格和代码块挂载后高度还会变，内容变高时再跟一次。
  useEffect(() => {
    if (!content.current) return;
    const observer = new ResizeObserver(follow);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [follow]);

  return (
    <div
      ref={scroller}
      className="relative min-h-0 flex-1 overflow-y-auto"
      data-testid={TID_LIBRARY_THREAD}
      onScroll={(event) => {
        const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
        if (scrollHeight - clientHeight - scrollTop <= BOTTOM_TOLERANCE_PX)
          following.current = true;
        else if (scrollTop < previousTop.current) following.current = false;
        previousTop.current = scrollTop;
      }}
    >
      <div
        ref={content}
        className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-5 @xl/library:px-6"
      >
        {turns.map((turn) => (
          <LibraryTurnView key={turn.id} turn={turn} canAsk={canAsk} actions={actions} />
        ))}
      </div>
    </div>
  );
}
