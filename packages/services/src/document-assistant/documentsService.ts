import type { AssistantDocumentGroups, LibraryDocument } from "@mcode/shared";
import type { IAssistantDocumentsService } from "./documentsContract.js";
import { toPublicError } from "./failure.js";
import {
  documentsQuerySchema,
  libraryIdSchema,
  pageSchema,
  parseInput,
  recentSchema,
} from "./inputSchemas.js";
import { hasAccounts } from "./pageAccounts.js";
import type { PageLookup } from "./pageLookup.js";
import type { AssistantParts } from "./parts.js";
import { isRecentEnabled, listRecent, noteRecent, setRecentEnabled } from "./settingsStore.js";

const MAX_GROUP = 50;
const MAX_WORDS = 12;
/** 一句话里到处都有的词，拿去找文档只会找出不相关的。 */
const COMMON = new Set(
  "帮我 我们 这个 那个 这些 那些 这篇 这份 一下 所有 全部 里面 改成 没有 文档 表格 the this that please and document".split(
    " ",
  ),
);

export function createDocumentsService(
  parts: AssistantParts,
  pages: PageLookup,
): IAssistantDocumentsService {
  const { catalog, database, editing, logger, notifier } = parts;

  async function run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw toPublicError(error, operation, logger);
    }
  }

  async function groups(query: string): Promise<AssistantDocumentGroups> {
    const words = wordsOf(query);
    const recent = await database.read(
      (db) => ({ enabled: isRecentEnabled(db), ids: listRecent(db, MAX_GROUP) }),
      { enabled: true, ids: [] },
    );
    const list = async (input: Parameters<typeof catalog.listDocuments>[0]) =>
      (await catalog.listDocuments(input)).items.map(
        ({ matches: _matches, ...document }): LibraryDocument => document,
      );
    const shown = new Set<string>();
    // 一篇只出现在最靠前的一组。
    const group = (documents: readonly LibraryDocument[]) => {
      const fresh = documents.filter(({ id }) => !shown.has(id)).slice(0, MAX_GROUP);
      for (const { id } of fresh) shown.add(id);
      return fresh;
    };
    const found = words.length > 0 ? await list({ query: words.join(" "), limit: MAX_GROUP }) : [];
    const related = group(found.filter((document) => isRelated(document, words)));
    const starred = group(await list({ starredOnly: true, limit: MAX_GROUP * 2 }));
    const opened =
      recent.ids.length > 0 ? await list({ documentIds: recent.ids, limit: MAX_GROUP }) : [];
    const order = new Map(recent.ids.map((id, index) => [id, index]));
    opened.sort((left, right) => order.get(left.id)! - order.get(right.id)!);
    return {
      related,
      starred,
      recent: group(opened),
      recentEnabled: recent.enabled,
      others: group(await list({ limit: MAX_GROUP + shown.size })),
    };
  }

  return {
    listDocuments: (input) =>
      run("list-documents", () => groups(parseInput(documentsQuerySchema, input).query)),
    noteOpened: (input) =>
      run("note-opened", async () => {
        const { libraryId } = parseInput(libraryIdSchema, input);
        if (!(await hasAccounts(editing)) || !(await catalog.getDocument(libraryId))) return;
        await database.create((db) => noteRecent(db, libraryId, Date.now()));
        notifier.changed();
      }),
    setRecent: (input) =>
      run("set-recent", async () => {
        const { enabled } = parseInput(recentSchema, input);
        // 本来就是开着的；只有关掉才需要记住。
        if (enabled) await database.write((db) => setRecentEnabled(db, true), undefined);
        else await database.create((db) => setRecentEnabled(db, false));
        notifier.changed();
      }),
    resolvePage: (input) =>
      run("resolve-page", () => {
        const { url, accountId } = parseInput(pageSchema, input);
        return pages.resolve(url, accountId ?? null);
      }),
  };
}

/** 正在写的是一句话，拆成词再查；只有一个字的词到处都有，不用。 */
function wordsOf(query: string): string[] {
  const words = [...new Intl.Segmenter("zh", { granularity: "word" }).segment(query)]
    .filter(({ isWordLike }) => isWordLike)
    .map(({ segment }) => segment.toLowerCase())
    .filter((word) => word.length > 1 && !COMMON.has(word));
  return [...new Set(words)].slice(0, MAX_WORDS);
}

/** 只有正文里碰巧提到一个词的不算相关；写得少、像在搜索时都算。 */
function isRelated(
  { title, fileName, docType, department, keywords }: LibraryDocument,
  words: readonly string[],
): boolean {
  if (words.length <= 2) return true;
  const label = [title, fileName, docType, department, ...keywords].join(" ").toLowerCase();
  return words.some((word) => label.includes(word));
}
