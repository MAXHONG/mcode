/**
 * 全局样式清掉了所有焦点描边和阴影（styles.css）。文档助手卡片上的按钮会真的改公司文档，只用键盘时必须看得出
 * 停在哪个上面，所以用伪元素画一圈，放在卡片最外层；用鼠标点时不出现。
 */
export const CARD_FOCUS_CLASS =
  "[&_:is(button,[role=checkbox]):focus-visible]:relative [&_:is(button,[role=checkbox]):focus-visible]:after:pointer-events-none [&_:is(button,[role=checkbox]):focus-visible]:after:absolute [&_:is(button,[role=checkbox]):focus-visible]:after:-inset-1 [&_:is(button,[role=checkbox]):focus-visible]:after:rounded-[inherit] [&_:is(button,[role=checkbox]):focus-visible]:after:border-2 [&_:is(button,[role=checkbox]):focus-visible]:after:border-foreground [&_:is(button,[role=checkbox]):focus-visible]:after:content-['']";

/** 单独一个按钮用的；圈画在里面，不会被滚动区域切掉。 */
export const ROW_FOCUS_CLASS =
  "relative outline-none focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:rounded-[inherit] focus-visible:after:border-2 focus-visible:after:border-foreground focus-visible:after:content-['']";
