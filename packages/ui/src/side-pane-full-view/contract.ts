// side-pane-full-view 模块契约（spec：docs/ui/side-pane-full-view.md）。
// 只放类型；运行时实现经 index.ts 暴露。
import type { LucideIcon } from "lucide-react";

export type SidePaneFullViewSurface = "conversation" | "side-pane";
export type SidePaneFullViewFloating = "collapsed" | "expanded" | "minimized";
/** docked：会话占网页右边固定一栏。只有公司文档助手的工作台有，对话页没有。 */
export type SidePaneFullViewPlacement = SidePaneFullViewFloating | "docked";
/**
 * 工作台按自己的宽度分三档：wide 放得下三栏，medium 放得下网页和一边，narrow 只放得下网页。
 * 对话页不分档，为 null。
 */
export type SidePaneFullViewTier = "wide" | "medium" | "narrow";

export interface SidePaneFullViewState {
  readonly surface: SidePaneFullViewSurface;
  readonly floating: SidePaneFullViewFloating;
  /** 选了停靠。窄档里放不下，只是不停靠，不改这个选择，窗口变宽后停回去。 */
  readonly docked?: boolean;
  /** 窄档另记一份：那里平时只留圆按钮，和宽一些时选的互不影响。 */
  readonly narrow?: SidePaneFullViewFloating;
}

export interface SidePaneFullViewController {
  /** 生效中的完整视图；面板关闭、平台不支持或当前 owner 没有记录时为 null。 */
  readonly fullView: SidePaneFullViewState | null;
  /** 不传 state 时只在还没有进入时生效；传了就按它摆，中途离开过、记录还在时也一样。 */
  enter(state?: SidePaneFullViewState): void;
  exit(): void;
  toggle(): void;
  setSurface(surface: SidePaneFullViewSurface): void;
  /** tier 是现在的宽度档位，工作台必须传；对话页不传。 */
  setPlacement(placement: SidePaneFullViewPlacement, tier?: SidePaneFullViewTier | null): void;
}

export type FloatingAnchor =
  | "top-left"
  | "top-right"
  | "left-center"
  | "right-center"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export type SidePaneFullViewHostMode = "normal" | "conversation" | "docked" | "floating";

/** 宿主里放的是文档助手时的说法和操作；对话页不传。 */
export interface SidePaneFullViewWorkbenchControls {
  readonly icon: LucideIcon;
  /** 写在收起的浮窗上：浮窗盖在网页上面，要一眼看出它是 AI，不是网页的一部分。 */
  readonly title: string;
  readonly minimizeLabel: string;
  readonly restoreLabel: string;
  /** 缩成圆按钮以后，还有事情等用户决定。 */
  readonly waitingLabel: string;
  /** 窄得放不下停靠栏时为 null。 */
  readonly onDock: (() => void) | null;
}

export type ConversationPanePresentation = "docked" | "floating";

export interface FloatingAnswer {
  readonly rowId: number;
  readonly text: string;
  /** 只有文档助手给；对话页的回答只有 text，气泡只弹两行字。 */
  readonly details?: FloatingAnswerDetails;
}

/** 文档助手做完、停住或列出表格：两行字装不下，直接展开会话；展开不合适时，要紧的写在气泡里。 */
export interface FloatingAnswerDetails {
  /** 写在 text 下面的说明，每条最多两行，例如做了什么、还需要用户做几件。 */
  readonly lines: readonly string[];
  readonly openLabel: string;
  /** 不用展开就能做的一件事，例如退回去。 */
  readonly action: { readonly label: string; readonly run: () => void } | null;
}

export interface ConversationPaneFloatingStatus {
  readonly running: boolean;
  readonly blockingInteractionId: string | null;
  /** 当前对话 owner（正式任务 taskId，草稿 `__draft__`）；回答气泡按它分开记录。 */
  readonly ownerKey: string;
  /**
   * 时间线最后一个回合的运行状态与最终回答，二者取自同一个 render unit；
   * 尚无时间线上报时为 null。
   */
  readonly latestTurn: {
    readonly turnKey: string | null;
    readonly running: boolean;
    readonly answer: FloatingAnswer | null;
  } | null;
}

/**
 * 每个 owner 的回答气泡。seenTurnKey 是已经算作「看过」的最后一个回合：
 * undefined 表示还没建立基线（第一次看到该 owner，或刚回到浮窗形态）；null 表示基线时正在运行、
 * 还没有看过的已结束回合。之后出现 turnKey 不同、已结束且有最终回答的回合就弹出。
 * 不依赖观察到「运行中」：很快结束的回合可能在一次渲染里就从未开始变成已结束。
 */
export interface FloatingAnswerBubbleState {
  readonly seenTurnKey: string | null | undefined;
  readonly answer: FloatingAnswer | null;
}

export interface ConversationPanePresentationValue {
  readonly presentation: ConversationPanePresentation;
  /** 焦点 pane 上报运行状态与阻塞交互，供浮窗操作栏和最小化按钮展示。 */
  readonly reportFloatingStatus: (status: ConversationPaneFloatingStatus) => void;
  /** 焦点 pane 上报底部输入区实测高度，浮窗收起态按它裁剪。 */
  readonly reportComposerDockHeight: (heightPx: number) => void;
}
