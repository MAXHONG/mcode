/** 按电脑的语言输出中文或英文。 */
const chinese = Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh");

export function t(zh: string, en: string): string {
  return chinese ? zh : en;
}

export function textOf(text: { "zh-CN": string; "en-US": string }): string {
  return chinese ? text["zh-CN"] : text["en-US"];
}
