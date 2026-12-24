#!/usr/bin/env -S pnpm exec tsx
// 发版前运行：公司文档助手“怎么点”的官方说明页有没有变、步骤里的按钮名还在不在、有没有太久没核对。
// 有变化时由人看过页面、改好步骤和 checkedOn，再用 --update 更新基线。
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { GUIDES } from "../packages/services/src/document-assistant/guides/index.js";
import { ASSISTANT_LIMITS, type AssistantGuide } from "../packages/shared/src/index.js";

const DAY_MS = 24 * 60 * 60_000;
const TIMEOUT_MS = 30_000;
const MIN_PAGE_CHARS = 80;
const BASELINE = fileURLToPath(
  new URL(
    "../packages/services/src/document-assistant/guides/pages.baseline.json",
    import.meta.url,
  ),
);

const update = process.argv.includes("--update");
const baseline = JSON.parse(await readFile(BASELINE, "utf8").catch(() => "{}")) as Record<
  string,
  string
>;
const pages: Record<string, string> = {};
const problems: string[] = [];

for (const guide of GUIDES) {
  const report = (problem: string) => problems.push(`${guide.id}：${problem}（${guide.url}）`);
  if (Date.now() - Date.parse(guide.checkedOn) > ASSISTANT_LIMITS.guideDays * DAY_MS)
    report(`超过 ${ASSISTANT_LIMITS.guideDays} 天没有核对，用户看不到步骤`);
  let text: string;
  try {
    text = await pageText(guide);
  } catch (error) {
    report(`页面读不了：${(error as Error).message}`);
    continue;
  }
  const missing = buttons(guide).filter((name) => !text.includes(name));
  if (missing.length > 0) report(`页面里没有提到：${missing.join("、")}`);
  pages[guide.id] = createHash("sha256").update(text).digest("hex").slice(0, 16);
  if (!update && baseline[guide.id] !== pages[guide.id]) report("页面内容变了，重新核对步骤");
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else if (update) {
  await writeFile(BASELINE, `${JSON.stringify(pages, null, 2)}\n`);
  console.log(`已更新基线：${GUIDES.length} 条。`);
} else console.log(`${GUIDES.length} 条都和官方说明页对得上。`);

/** 只取正文，页面里的脚本和样式变了不算。 */
async function pageText({ connector, url }: AssistantGuide): Promise<string> {
  const isMarkdown = connector === "dingtalk";
  const response = await fetch(isMarkdown ? `${url}.md` : url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.text();
  const text = isMarkdown ? body.slice(body.search(/^# /mu)) : embeddedText(body);
  const plain = text.replace(/!\[[^\]]*\]\([^)]*\)|[\s*“”「」]/gu, "");
  if (plain.length < MIN_PAGE_CHARS) throw new Error("没有找到正文");
  return plain;
}

/** 飞书的正文在页面自带的数据里，是其中最长的一段文字。 */
function embeddedText(html: string): string {
  const texts = [...html.matchAll(/"text":("(?:[^"\\]|\\.)*")/gu)].map(
    ([, json]) => JSON.parse(json!) as string,
  );
  return texts.reduce((longest, text) => (text.length > longest.length ? text : longest), "");
}

/** 步骤里用引号写的按钮名；单个符号是图标，页面上多半是图片。 */
function buttons({ steps }: AssistantGuide): string[] {
  const names = steps.flatMap((step) => [...step["zh-CN"].matchAll(/“([^”]{2,})”/gu)]);
  return [...new Set(names.map(([, name]) => name!.replace(/\s/gu, "")))];
}
