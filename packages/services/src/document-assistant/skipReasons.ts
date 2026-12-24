import type { AssistantSkipReason } from "@mcode/shared";

/** 说给模型听的原因；界面按自己的语言写。 */
const TEXTS: Readonly<Record<AssistantSkipReason, string>> = {
  unchanged: "已经是要写的内容",
  "changed-by-others": "读过之后被别人改了",
  gone: "已经不在了",
  "column-changed": "列名变了",
  "read-only": "不能填",
  locked: "被锁定",
  "merged-cell": "在合并的单元格里",
  formula: "原来是公式",
  "invalid-value": "内容不符合这一列的要求",
  "option-missing": "这一列没有这个选项",
  "person-unknown": "找不到这个人",
  "rules-unknown": "查不到这一列能填哪些选项",
  refused: "平台不接受",
  "by-hand": "平台没有开放这一步，要用户自己在网页上做",
  "not-undoable": "退不回来",
  declined: "用户没有同意",
  "left-out": "用户说了不要改",
  "depends-on-failed": "这条评论的前一步没有做",
  "row-incomplete": "同一行要先写的内容没有写成，所以这一格也没有改",
  "not-reached": "还没有做到",
  "no-content": "没有写出内容",
  "original-cleared": "原来的内容已经清除",
};

export const skipReasonText = (reason: AssistantSkipReason): string => TEXTS[reason];
