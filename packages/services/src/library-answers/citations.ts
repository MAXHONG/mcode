import {
  formatLibraryCitationHref,
  parseLibraryCitationHref,
  type LibraryTurn,
} from "@mcode/shared";
import type { SourceRegistry } from "./sourceRegistry.js";

const RANGE = String.raw`S\d{1,4}(?:\s{0,2}[-–—~～至到]\s{0,2}S?\d{1,4})?`;
const LIST = String.raw`${RANGE}(?:(?:\s{0,2}[,，、;；]\s{0,2}|\s{1,2})${RANGE})*`;
const URL_PART = String.raw`\((?:https?:|#|/)[^()\s]*\)`;
const PREFIX = String.raw`(?:来源|出处|参见|见)\s{0,2}[:：]?\s{0,2}`;
const SQUARE_MARK = String.raw`[\[［【]\s{0,2}\^?(?:${PREFIX})?${LIST}\s{0,2}[\]］】](?:${URL_PART})?`;
const roundMark = (prefix: string) =>
  String.raw`[（(]\s{0,2}\^?${prefix}${LIST}\s{0,2}[）)](?:${URL_PART})?`;
/** 连在一起的多个标记，或“来源：S1、S2”这种没有括号的写法。 */
const marksOf = (mark: string) =>
  new RegExp(
    String.raw`([ \t]{0,4})((?:${mark})(?:[ \t]{0,2}[,，、]?[ \t]{0,2}(?:${mark}))*|(?<=(?:来源|出处)\s{0,2}[:：]\s{0,2})${LIST}(?![\w级]))`,
    "giu",
  );
/** 事故级别常写成“（S2）”：答案里已经用方括号写出处时，圆括号里只有 S0 到 S5 的不当作出处。 */
const BEYOND_LEVELS = String.raw`(?=[^（）()\n]{0,200}?(?:(?<!\d)[6-9]|\d{2}))`;
const STRICT_MARKS = marksOf(`${SQUARE_MARK}|${roundMark(PREFIX)}|${roundMark(BEYOND_LEVELS)}`);
const LOOSE_MARKS = marksOf(`${SQUARE_MARK}|${roundMark(`(?:${PREFIX})?`)}`);
const HAS_SQUARE_MARK = new RegExp(SQUARE_MARK, "iu");
const DOCUMENT_MARK = /(《[^《》\n]*》)?[ \t]{0,2}[[【]\s{0,2}(D\d{1,4})\s{0,2}[\]】]/giu;
const EMPTY_MARK = /[（(]\s*(?:来源|出处|参见|见)\s*[:：]?\s*[）)]|（\s*）/gu;
const ANCHOR_LINK = /\[([^[\]\n]*)\]\(\s{0,4}<?(#[^()\s>]{1,300})>?[^()\n]{0,200}\)/gu;
const INLINE_CODE = /(?<!`)(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/gu;

/** 去掉写在正文里的思考过程；有的模型只输出结束标签，或在中途被截断。 */
export function stripThinking(text: string): string {
  const closed = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/giu, "");
  const afterClose = closed.split(/<\/think(?:ing)?>/iu).at(-1)!;
  return afterClose.split(/<think(?:ing)?>/iu)[0]!.trim();
}

/** 有的模型把整篇答案包在 markdown 代码块里，去掉外壳后才能显示和识别出处。 */
export function unwrapMarkdownFence(text: string): string {
  const inner = /^```(?:markdown|md)[ \t]*\n([\s\S]*?)\n?```$/iu.exec(text)?.[1];
  return inner === undefined || inner.includes("```") ? text : inner.trim();
}

interface RenderedAnswer {
  text: string;
  /** 第 i 项是正文里编号 i+1 对应的来源编号。 */
  labels: string[];
}

/** 把 [S1] 换成按首次出现编号的出处链接；没有登记过的编号删除，代码里的内容不动。 */
export function renderCitations(
  answer: string,
  registry: SourceRegistry,
  turnId: string,
): RenderedAnswer {
  const labels: string[] = [];
  const link = (label: string) => {
    let index = labels.indexOf(label) + 1;
    if (index === 0) index = labels.push(label);
    return `[${index}](${formatLibraryCitationHref({ turnId, index })})`;
  };
  const marks = HAS_SQUARE_MARK.test(answer) ? STRICT_MARKS : LOOSE_MARKS;
  const text = mapProse(answer, (prose) => {
    let removed = false;
    const linked = prose
      // 出处链接只由程序生成；文档里夹带的同类链接会指向不相干的出处。
      .replace(ANCHOR_LINK, (whole: string, name: string, href: string) => {
        if (!parseLibraryCitationHref(href)) return whole;
        return /^\d*$/u.test(name) ? "" : name;
      })
      .replace(marks, (whole: string, space: string, found: string, ...rest: unknown[]) => {
        const known = labelsIn(found).filter((label) => registry.source(label));
        if (known.length > 0) return space + [...new Set(known)].map(link).join("");
        removed = true;
        const [offset, source] = rest as [number, string];
        return space && /^[\p{L}\p{N}]/u.test(source.slice(offset + whole.length)) ? space : "";
      })
      .replace(DOCUMENT_MARK, (whole: string, title: string | undefined, label: string) => {
        const document = registry.documentByLabel(label);
        return document ? (title ?? `《${document.title}》`) : whole;
      });
    return removed ? linked.replace(EMPTY_MARK, "") : linked;
  });
  return { text, labels };
}

/** 把历史答案里的出处链接换回本轮的来源编号，追问时才能继续引用。 */
export function restoreCitations(turn: LibraryTurn, registry: SourceRegistry): string {
  for (const citation of turn.citations) registry.addEarlier(turn.id, citation);
  return turn.answer.replace(ANCHOR_LINK, (whole: string, _name: string, href: string) => {
    const target = parseLibraryCitationHref(href);
    if (!target) return whole;
    const label = registry.labelOfEarlier(target.turnId, target.index);
    return label ? `[${label}]` : "";
  });
}

/** 不在问答界面里显示时，出处链接只留 [1] 这样的编号，和 citations 的 index 对应。 */
export function numberCitations(answer: string): string {
  return answer.replace(ANCHOR_LINK, (whole: string, _name: string, href: string) => {
    const target = parseLibraryCitationHref(href);
    return target ? `[${target.index}]` : whole;
  });
}

function labelsIn(marks: string): string[] {
  const labels: string[] = [];
  const text = marks.replace(new RegExp(URL_PART, "gu"), "");
  for (const match of text.matchAll(/S(\d{1,4})(?:\s*[-–—~～至到]\s*S?(\d{1,4}))?/giu)) {
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    // 跨度过大的“区间”不是在逐条引用，只认两端。
    if (to >= from && to - from <= 50)
      for (let value = from; value <= to; value += 1) labels.push(`S${value}`);
    else labels.push(`S${from}`, `S${to}`);
  }
  return labels;
}

/** 逐段处理代码块和行内代码以外的文字。 */
function mapProse(markdown: string, map: (prose: string) => string): string {
  const output: string[] = [];
  let prose: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (prose.length > 0) output.push(mapAroundInlineCode(prose.join("\n"), map));
    prose = [];
  };
  for (const line of markdown.split("\n")) {
    const mark = /^\s*(`{3,}(?=[^`]*$)|~{3,})/u.exec(line)?.[1];
    if (fence) {
      output.push(line);
      if (mark && mark.startsWith(fence) && line.trim() === mark) fence = null;
    } else if (mark) {
      flush();
      output.push(line);
      fence = mark;
    } else prose.push(line);
  }
  flush();
  return output.join("\n");
}

function mapAroundInlineCode(prose: string, map: (prose: string) => string): string {
  let output = "";
  let end = 0;
  for (const code of prose.matchAll(INLINE_CODE)) {
    output += map(prose.slice(end, code.index)) + code[0];
    end = code.index + code[0].length;
  }
  return output + map(prose.slice(end));
}
