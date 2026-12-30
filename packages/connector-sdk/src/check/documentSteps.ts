import { realpath, rm, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type {
  WireDocumentContent,
  WireDocumentItem,
  WireSourceCandidate,
} from "@mcode/shared/connector-protocol";
import { ConnectorError } from "../connectorError.js";
import { checkUndeclared, callDeclared } from "./declared.js";
import { t } from "./language.js";
import { readAllPages } from "./paging.js";
import type { ConnectorProgram } from "./program.js";
import { CheckFailure, type Report, requireNoIssues, type StepNotes } from "./report.js";
import { findIssues } from "./shape.js";
import {
  checksShape,
  contentShape,
  documentPageShape,
  foundShape,
  isReadable,
  sourcePageShape,
  sourceShape,
} from "./wireShapes.js";

const MAX_SHOWN_SOURCES = 10;
const VERIFY_SAMPLE = 20;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const OPEN_MS = 300_000;
const DECLARATION = "capabilities.documents";

export interface DocumentOptions {
  /** 来源的 remoteId 或名称；不给就用第一个。 */
  source?: string;
  /** 用户会粘贴的链接。 */
  link?: string;
  /** 最多打开几篇。 */
  open: number;
  /** 私有目录的真实路径。 */
  directory: string;
  /** 清单里声明了平台搜索。 */
  search: boolean;
}

/** 列来源 → 列文档 → 核实 → 打开，走一遍 Mcode 同步时的顺序。 */
export async function checkDocuments(
  program: ConnectorProgram,
  report: Report,
  options: DocumentOptions,
): Promise<void> {
  const sources = await report.step("documents/listSources", async (notes) => {
    const { pages, count } = await readAllPages(
      "documents/listSources",
      sourcePageShape,
      (cursor) => callDeclared(program, DECLARATION, "documents/listSources", { cursor }),
    );
    const items = pages.flatMap((page) => page.items);
    notes.result(t(`${count} 个，${pages.length} 页`, `${count} on ${pages.length} page(s)`));
    for (const { name, kind } of items.slice(0, MAX_SHOWN_SOURCES)) notes.note(`${kind}  ${name}`);
    warnDuplicates(items, notes);
    return items;
  });

  await report.step("documents/resolveLink", (notes) => checkUnknownLink(program, notes));
  const ownUrl = sources?.[0]?.url;
  const linked = options.link ? await checkLink(program, report, options.link) : undefined;
  if (!options.link && ownUrl) await checkLink(program, report, ownUrl, { optional: true });
  const source = options.source
    ? sources?.find(({ remoteId, name }) => [remoteId, name].includes(options.source ?? ""))
    : (linked ?? sources?.[0]);
  if (!source) {
    report.line(
      options.source
        ? t(`没有“${options.source}”这个来源。`, `There is no source "${options.source}".`)
        : t("没有可以用的来源，后面的步骤没有运行。", "No source to use, so the rest was skipped."),
    );
    if (options.source) report.failed++;
    return;
  }

  const documents = await report.step("documents/list", async (notes) => {
    notes.note(t(`来源：${source.name}`, `source: ${source.name}`));
    const { remoteId } = source;
    const { pages, count } = await readAllPages("documents/list", documentPageShape, (cursor) =>
      callDeclared(program, DECLARATION, "documents/list", { source: { remoteId }, cursor }),
    );
    const items = pages.flatMap((page) => page.items);
    const readable = items.filter(isReadable).length;
    notes.result(
      t(
        `${count} 篇，${readable} 篇可读，${pages.length} 页，列完整了`,
        `${count} documents, ${readable} readable, ${pages.length} page(s), complete`,
      ),
    );
    warnDuplicates(items, notes);
    if (items.some((item) => item.modifiedAt > 0 && item.modifiedAt < 1e11))
      notes.warn(
        t("modifiedAt 太小，应该是毫秒", "modifiedAt is too small; it must be in milliseconds"),
      );
    return items;
  });

  if (!source || !documents) return;
  await report.step("$/cancel", () =>
    program.callThenCancel("documents/list", {
      source: { remoteId: source.remoteId },
      cursor: null,
    }),
  );
  await checkSearch(program, report, documents, options.search);
  if (documents.length === 0) return;
  await checkVerify(program, report, documents);
  for (const document of pickToOpen(documents, options.open))
    await checkOpen(program, report, document, options.directory);
}

async function checkUnknownLink(program: ConnectorProgram, notes: StepNotes): Promise<void> {
  const url = "https://mcode-check.invalid/not-yours";
  const call = callDeclared(program, DECLARATION, "documents/resolveLink", { url });
  const error = await call.catch((reason: unknown) => reason);
  if (error instanceof CheckFailure) throw error;
  if (!(error instanceof ConnectorError) || error.code !== "link-unsupported")
    throw new CheckFailure([
      t(
        "不认识的链接要返回错误 link-unsupported",
        "a link that is not yours must return the error link-unsupported",
      ),
    ]);
  notes.result(t("不认识的链接被拒绝", "an unknown link is refused"));
}

/** 来源自己的网址不一定能换回来源，认不出来只提醒；--link 给的必须能认出来。 */
async function checkLink(
  program: ConnectorProgram,
  report: Report,
  url: string,
  { optional = false } = {},
): Promise<WireSourceCandidate | undefined> {
  return report.step("documents/resolveLink", async (notes) => {
    try {
      const source = await program.call("documents/resolveLink", { url });
      requireNoIssues(findIssues(sourceShape, source, "documents/resolveLink"));
      notes.result(`${source.kind}  ${source.name}`);
      return source;
    } catch (error) {
      const unsupported = error instanceof ConnectorError && error.code === "link-unsupported";
      if (!optional || !unsupported) throw error;
      notes.warn(
        t("认不出自己给出的来源链接", "it does not recognize the url it gave for its own source"),
      );
      return undefined;
    }
  });
}

async function checkVerify(
  program: ConnectorProgram,
  report: Report,
  documents: WireDocumentItem[],
): Promise<void> {
  await report.step("documents/verify", async (notes) => {
    const sample = documents.slice(0, VERIFY_SAMPLE);
    const asked = sample.map(({ remoteId, remoteType }) => ({ remoteId, remoteType }));
    const result = await callDeclared(program, DECLARATION, "documents/verify", {
      documents: asked,
    });
    requireNoIssues(findIssues(checksShape, result, "documents/verify"));
    const states = new Map(result.items.map(({ remoteId, state }) => [remoteId, state]));
    const present = asked.filter(({ remoteId }) => states.get(remoteId) === "present").length;
    notes.result(t(`${present}/${asked.length} 篇还在`, `${present}/${asked.length} present`));
    if (present < asked.length)
      notes.warn(
        t(
          "刚刚列出的文档没有全部核实为 present",
          "some documents that were just listed are not reported as present",
        ),
      );
  });
}

async function checkSearch(
  program: ConnectorProgram,
  report: Report,
  documents: WireDocumentItem[],
  declared: boolean,
): Promise<void> {
  const term = documents[0]?.title.replace(/\.[^.]*$/u, "").slice(0, 20) || "Mcode";
  const params = { terms: [term], limit: 20 };
  const declaration = "documents.search: true";
  if (!declared) return checkUndeclared(program, report, "documents/search", params, declaration);
  await report.step("documents/search", async (notes) => {
    const found = await callDeclared(program, declaration, "documents/search", params);
    requireNoIssues(findIssues(foundShape, found, "documents/search"));
    notes.result(t(`搜到 ${found.remoteIds.length} 篇`, `${found.remoteIds.length} found`));
  });
}

async function checkOpen(
  program: ConnectorProgram,
  report: Report,
  listed: WireDocumentItem,
  directory: string,
): Promise<void> {
  const document = { remoteId: listed.remoteId, remoteType: listed.remoteType };
  await report.step(`documents/open ${listed.format}`, async (notes) => {
    notes.note(listed.title);
    const content = await callDeclared(
      program,
      DECLARATION,
      "documents/open",
      { document, knownVersion: null, purpose: "view" },
      OPEN_MS,
    );
    requireNoIssues(findIssues(contentShape, content, "documents/open"));
    if (content.kind === "not-modified")
      throw new CheckFailure([
        t(
          "knownVersion 是 null 时不能返回 not-modified",
          "must not return not-modified when knownVersion is null",
        ),
      ]);
    notes.result(await describeContent(content, directory));
    if (content.version !== listed.version)
      throw new CheckFailure([
        t(
          "version 和列目录时不一样：每次打开都会被当成“更新了”",
          "version differs from the one in documents/list, so every open would look like an update",
        ),
      ]);
    const again = await program.call(
      "documents/open",
      { document, knownVersion: content.version, purpose: "answer" },
      OPEN_MS,
    );
    if (again.kind === "file") await rm(join(directory, again.path), { force: true });
    if (again.kind !== "not-modified")
      notes.warn(
        t(
          "版本没变时应该返回 not-modified，省一次正文请求",
          "return not-modified when the version is unchanged, to save a download",
        ),
      );
  });
}

/** 只说种类和大小，不打印正文。文件像 Mcode 一样核对位置和大小，看完就删。 */
async function describeContent(content: WireDocumentContent, directory: string): Promise<string> {
  switch (content.kind) {
    case "text":
      return t(
        `${content.format}，${content.text.length} 字`,
        `${content.format}, ${content.text.length} characters`,
      );
    case "sheets": {
      const rows = content.sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0);
      return t(
        `${content.sheets.length} 张表，${rows} 行`,
        `${content.sheets.length} sheets, ${rows} rows`,
      );
    }
    case "file": {
      const path = join(directory, content.path);
      const actual = await realpath(path).catch(() => null);
      if (!actual)
        throw new CheckFailure([`documents/open.path: ${t("没有这个文件", "no such file")}`]);
      const inside = relative(directory, actual);
      if (inside === ".." || inside.startsWith(`..${sep}`))
        throw new CheckFailure([
          `documents/open.path: ${t("不在私有目录里", "outside the private directory")}`,
        ]);
      const { size } = await stat(actual);
      await rm(actual, { force: true });
      if (size > MAX_FILE_BYTES)
        throw new CheckFailure([`documents/open.path: ${t("超过 100 MB", "larger than 100 MB")}`]);
      return t(`${content.format} 文件，${size} 字节`, `${content.format} file, ${size} bytes`);
    }
    default:
      return content.kind;
  }
}

/** 每种格式先各取一篇，不够再补。 */
function pickToOpen(documents: WireDocumentItem[], limit: number): WireDocumentItem[] {
  const readable = documents.filter(isReadable);
  const first = [...Map.groupBy(readable, (item) => item.format).values()].flatMap((group) =>
    group.slice(0, 1),
  );
  return [...new Set([...first, ...readable])].slice(0, limit);
}

function warnDuplicates(items: ReadonlyArray<{ remoteId: string }>, notes: StepNotes): void {
  const repeated = items.length - new Set(items.map(({ remoteId }) => remoteId)).size;
  if (repeated > 0)
    notes.warn(t(`${repeated} 项的 remoteId 重复`, `${repeated} items repeat a remoteId`));
}
