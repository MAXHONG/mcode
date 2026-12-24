// Side Pane 完整视图的纯模型：状态类型与浮窗几何。spec：docs/ui/side-pane-full-view.md
// 只做纯计算，不读写 DOM / 存储；宿主组件负责测量 slot 并把结果写成 CSS 变量。
import type {
  ConversationPaneFloatingStatus,
  FloatingAnchor,
  FloatingAnswerBubbleState,
  SidePaneFullViewPlacement,
  SidePaneFullViewState,
  SidePaneFullViewTier,
} from "@/side-pane-full-view/contract.js";

export const SIDE_PANE_FULL_VIEW_ENTER_STATE: SidePaneFullViewState = {
  surface: "side-pane",
  floating: "collapsed",
};

/** 点“AI 阅读”进工作台：会话开着，停靠在网页右边；窄的时候停不下，展开了才看得到能问什么。 */
export const WORKBENCH_READ_ENTER_STATE: SidePaneFullViewState = {
  ...SIDE_PANE_FULL_VIEW_ENTER_STATE,
  docked: true,
  narrow: "expanded",
};

/** 点“放大编辑”进工作台：地方先留给网页，会话只留圆按钮，点开了照样停靠。 */
export const WORKBENCH_EDIT_ENTER_STATE: SidePaneFullViewState = {
  ...SIDE_PANE_FULL_VIEW_ENTER_STATE,
  floating: "minimized",
  docked: true,
  narrow: "minimized",
};

/**
 * 工作台的三档。wide 三栏是 224 + 840 + 360：840 以下网页里的登录框会被切掉；1440 的窗口去掉两边留白正好
 * 还放得下，所以不写成 1440。medium 只放得下网页和一边，停靠着会话时列表收进抽屉。
 */
const WORKBENCH_WIDE_MIN_PX = 1424;
const WORKBENCH_MEDIUM_MIN_PX = 1080;

export function resolveSidePaneFullViewTier(widthPx: number): SidePaneFullViewTier {
  if (widthPx >= WORKBENCH_WIDE_MIN_PX) return "wide";
  return widthPx >= WORKBENCH_MEDIUM_MIN_PX ? "medium" : "narrow";
}

export function resolveSidePaneFullViewPlacement(
  state: SidePaneFullViewState,
  tier: SidePaneFullViewTier | null,
): SidePaneFullViewPlacement {
  if (tier === "narrow") return state.narrow ?? "minimized";
  if (tier !== null && state.docked && state.floating !== "minimized") return "docked";
  return state.floating;
}

export function withSidePaneFullViewPlacement(
  state: SidePaneFullViewState,
  placement: SidePaneFullViewPlacement,
  tier: SidePaneFullViewTier | null,
): SidePaneFullViewState {
  if (placement === "docked") {
    return tier === null || tier === "narrow"
      ? state
      : { ...state, docked: true, floating: "collapsed" };
  }
  if (tier === "narrow") return { ...state, narrow: placement };
  // 停靠着收成圆按钮再展开要回到停靠；从停靠改成浮动才算换了选择。
  const undocks =
    placement !== "minimized" && resolveSidePaneFullViewPlacement(state, tier) === "docked";
  return { ...state, floating: placement, ...(undocks ? { docked: false } : {}) };
}

export const FLOATING_ANCHORS: readonly FloatingAnchor[] = [
  "top-left",
  "top-right",
  "left-center",
  "right-center",
  "bottom-left",
  "bottom-center",
  "bottom-right",
];

export const DEFAULT_FLOATING_ANCHOR: FloatingAnchor = "bottom-right";
export const FLOATING_MARGIN_PX = 16;
export const FLOATING_WIDTH_PX = 560;
export const FLOATING_EXPANDED_MAX_HEIGHT_PX = 640;
export const FLOATING_MINIMIZED_SIZE_PX = 48;
/** 指针移动不足该距离时，⠿ 与圆形按钮按点击处理。 */
export const FLOATING_DRAG_CLICK_THRESHOLD_PX = 4;

export interface FloatingRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface FloatingSize {
  readonly width: number;
  readonly height: number;
}

export interface FloatingPosition {
  readonly left: number;
  readonly top: number;
}

export function resolveFloatingWidth(slotWidth: number): number {
  return Math.max(0, Math.min(FLOATING_WIDTH_PX, slotWidth - FLOATING_MARGIN_PX * 2));
}

export function resolveFloatingExpandedHeight(slotHeight: number): number {
  return Math.max(
    0,
    Math.min(FLOATING_EXPANDED_MAX_HEIGHT_PX, slotHeight - FLOATING_MARGIN_PX * 2),
  );
}

export function clampFloatingPosition(
  position: FloatingPosition,
  slot: FloatingRect,
  size: FloatingSize,
): FloatingPosition {
  const maxLeft = slot.left + slot.width - size.width;
  const maxTop = slot.top + slot.height - size.height;
  return {
    left: Math.max(slot.left, Math.min(position.left, maxLeft)),
    top: Math.max(slot.top, Math.min(position.top, maxTop)),
  };
}

export function resolveFloatingPosition(
  anchor: FloatingAnchor,
  slot: FloatingRect,
  size: FloatingSize,
): FloatingPosition {
  const m = FLOATING_MARGIN_PX;
  const horizontal = anchor.includes("left")
    ? "start"
    : anchor.includes("right")
      ? "end"
      : "center";
  const vertical = anchor.startsWith("top")
    ? "start"
    : anchor.startsWith("bottom")
      ? "end"
      : "center";
  const left =
    horizontal === "start"
      ? slot.left + m
      : horizontal === "end"
        ? slot.left + slot.width - m - size.width
        : slot.left + (slot.width - size.width) / 2;
  const top =
    vertical === "start"
      ? slot.top + m
      : vertical === "end"
        ? slot.top + slot.height - m - size.height
        : slot.top + (slot.height - size.height) / 2;
  return clampFloatingPosition({ left, top }, slot, size);
}

/**
 * 最小化与恢复之间切换的缩放原点：圆形按钮与浮窗贴在同一个吸附角上，
 * 从这个角缩放，看起来是从按钮展开 / 收回按钮。
 */
export function resolveFloatingTransformOrigin(anchor: FloatingAnchor): string {
  const x = anchor.includes("left") ? "left" : anchor.includes("right") ? "right" : "center";
  const y = anchor.startsWith("top") ? "top" : anchor.startsWith("bottom") ? "bottom" : "center";
  return `${x} ${y}`;
}

/** 松手时按「窗口当前位置与各吸附位置静止坐标」的距离选最近的吸附点。 */
export function resolveNearestFloatingAnchor(
  position: FloatingPosition,
  slot: FloatingRect,
  size: FloatingSize,
): FloatingAnchor {
  let best: FloatingAnchor = DEFAULT_FLOATING_ANCHOR;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const anchor of FLOATING_ANCHORS) {
    const resting = resolveFloatingPosition(anchor, slot, size);
    const distance = Math.hypot(resting.left - position.left, resting.top - position.top);
    if (distance < bestDistance) {
      best = anchor;
      bestDistance = distance;
    }
  }
  return best;
}

export function parseFloatingAnchor(raw: unknown): FloatingAnchor | null {
  return typeof raw === "string" && (FLOATING_ANCHORS as readonly string[]).includes(raw)
    ? (raw as FloatingAnchor)
    : null;
}

/**
 * 回答气泡状态推进：第一次看到某 owner 时建立基线（已结束的回合算看过）；之后出现 turnKey 不同、
 * 已结束且有最终回答的回合就弹出并记为看过，新回答替换旧回答。
 * 修复原因：曾要求先看到「运行中」再看到结束才弹出；回放或很快的回答在一次渲染批次里就结束，
 * 界面从未处于运行中（E2E 采样 data-running 始终为 false），气泡永远不弹。
 *
 * clearsOnNextTurn：文档助手开始下一轮就收掉上一轮的气泡，不然新计划出来时上面还挂着旧结果；对话页一直留着。
 */
export function reduceFloatingAnswerBubbles(
  bubbles: ReadonlyMap<string, FloatingAnswerBubbleState>,
  status: Pick<ConversationPaneFloatingStatus, "ownerKey" | "latestTurn">,
  { clearsOnNextTurn = false }: { clearsOnNextTurn?: boolean } = {},
): ReadonlyMap<string, FloatingAnswerBubbleState> {
  const turn = status.latestTurn;
  if (!turn?.turnKey) return bubbles;
  const current = bubbles.get(status.ownerKey) ?? { seenTurnKey: undefined, answer: null };
  let next = current;
  if (current.seenTurnKey === undefined) {
    next = { ...current, seenTurnKey: turn.running ? null : turn.turnKey };
  } else if (!turn.running && turn.answer && turn.turnKey !== current.seenTurnKey) {
    next = { seenTurnKey: turn.turnKey, answer: turn.answer };
  } else if (clearsOnNextTurn && turn.running && current.seenTurnKey !== null) {
    // 停住后接着做、再停住，是同一个 turnKey，所以连看过的也一起忘掉。
    next = { seenTurnKey: null, answer: null };
  }
  if (next === current) return bubbles;
  const updated = new Map(bubbles);
  updated.set(status.ownerKey, next);
  return updated;
}

/** 点 × 或点气泡：清除该 owner 的气泡，基线不变。 */
export function dismissFloatingAnswerBubble(
  bubbles: ReadonlyMap<string, FloatingAnswerBubbleState>,
  ownerKey: string,
): ReadonlyMap<string, FloatingAnswerBubbleState> {
  const current = bubbles.get(ownerKey);
  if (!current?.answer) return bubbles;
  const updated = new Map(bubbles);
  updated.set(ownerKey, { ...current, answer: null });
  return updated;
}

/**
 * 离开浮窗形态时清空所有基线（保留已弹出的气泡）：回到浮窗时重新建立，
 * 在对话 tab 里已经看过的回答不会再弹出。
 */
export function rebaselineFloatingAnswerBubbles(
  bubbles: ReadonlyMap<string, FloatingAnswerBubbleState>,
): ReadonlyMap<string, FloatingAnswerBubbleState> {
  if (![...bubbles.values()].some((bubble) => bubble.seenTurnKey !== undefined)) return bubbles;
  return new Map([...bubbles].map(([key, bubble]) => [key, { ...bubble, seenTurnKey: undefined }]));
}

/** 气泡里只放纯文本：去掉 markdown 的代码块、链接、标题、列表与强调标记，合并空白。 */
export function resolveFloatingAnswerPreview(markdown: string): string {
  return (
    markdown
      .replace(/```[\s\S]*?(```|$)/g, " ")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
      // 下划线不当作强调：回答里常有 snake_case 等代码标识符。
      .replace(/(\*\*|~~|\*)(\S(?:.*?\S)?)\1/g, "$2")
      .replace(/\s+/g, " ")
      .trim()
  );
}
