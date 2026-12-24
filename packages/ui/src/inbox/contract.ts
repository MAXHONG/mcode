/** inbox-ui 对外契约：收件箱主视图、侧栏入口状态和桌面通知。 */

export interface InboxPageProps {
  /** 桌面版：关掉 Mcode 就不再收取，界面要写明。 */
  isDesktop?: boolean;
  /** 手机远控：只能看、改分类、改草稿和确认发送；设置、规则、问智能体都不显示。 */
  isWebRemoteControl?: boolean;
  /** 打开资料库里的这份文档；不传时草稿的出处打开原文的网址，没有网址的只显示标题。 */
  onOpenLibraryDocument?: (documentId: string) => void;
  /** 把一段文字放进新任务的输入框，不发送。 */
  onUseInNewTask?: (text: string) => void;
}

/** 侧栏入口。没有连接能收消息的账号，或当前连接没有收件箱时为 hidden；还没有开启收消息的也是 shown。 */
export interface InboxEntry {
  state: "loading" | "hidden" | "shown";
  /** 需要回复和需要处理、还没看过的。 */
  unread: number;
}
