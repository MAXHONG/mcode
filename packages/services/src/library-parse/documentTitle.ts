/** 软件自动填的标题不代表文档内容。 */
const DEFAULT_TITLE =
  /^(?:Microsoft (?:Word|Excel|PowerPoint)\b.*|(?:Word|Excel|PowerPoint) ?(?:Document|文档|演示文稿|Presentation)|Document\d*|文档\s*\d*|工作簿\s*\d*|无标题|untitled)$/iu;

export function usefulTitle(title: string | null | undefined): string | null {
  const text = title?.trim().replace(/\.(?:docx?|wps|xlsx?|pptx?|pdf)$/iu, "");
  return text && !DEFAULT_TITLE.test(text) ? text : null;
}
