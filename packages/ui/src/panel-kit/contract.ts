import type { IBroadcastService } from "@mcode/services";

/** panel-kit 对外契约：资料库、连接等页面共用的小组件、键盘焦点的去处，以及“收到广播就重新读取”的概况。 */
export type PanelTone = "neutral" | "progress" | "warning" | "danger";

export type ServiceOverviewState<Overview, Code> =
  | { status: "loading"; overview: null; issue: null }
  | { status: "ready"; overview: Overview; issue: null }
  | { status: "failed"; overview: null; issue: Code }
  /** 当前连接没有这个服务，例如手机远控。 */
  | { status: "unavailable"; overview: null; issue: null };

export interface ServiceOverviewSource<Overview, Code> {
  broadcast: IBroadcastService;
  /** 表示“请重新读取”的广播频道。 */
  channel: string;
  read(): Promise<Overview>;
  /** 服务没有开放时返回 true，不提示重试。 */
  isUnavailable(error: unknown): boolean;
  /** 记日志并换成错误码。 */
  report(error: unknown): Code;
}

/** 弹窗关掉、按钮消失之后，键盘焦点该回到哪里。 */
export interface FocusOrigin {
  element: HTMLElement;
  /** 从里到外包着它的区域；它已经不在时，退到还在的那一层。 */
  regions: Element[];
}

export interface ServiceOverviewStore<Overview, Code> {
  subscribe(listener: () => void): () => void;
  getState(): ServiceOverviewState<Overview, Code>;
  refresh(): Promise<void>;
  /** 写操作返回了新的概况时直接采用。 */
  accept(overview: Overview): void;
}

export interface ServiceQueryOptions<Code> {
  broadcast: IBroadcastService | null;
  /** 表示“请重新读取”的广播频道。 */
  channel: string;
  /** 看不见时不读，重新显示时再读。 */
  active: boolean;
  /** 换条件时先留着旧内容，避免列表在输入搜索词时闪空。 */
  keepPrevious?: boolean;
  /** 页面看得见时，隔这么久重读一次；内容会随时间变化时才需要。 */
  repeatMs?: number;
  /** 记日志并换成错误码。 */
  report(error: unknown): Code;
}

export interface ServiceQuery<T, Code> {
  /** 重读失败时保留上次读到的，同时给出 issue。 */
  data: T | null;
  /** 当前条件还没有读到结果。 */
  loading: boolean;
  issue: Code | null;
  refresh(): Promise<void>;
  /** 写入后服务会返回最新内容，直接采用，并让更早发出的读取作废。 */
  accept(data: T): void;
}
