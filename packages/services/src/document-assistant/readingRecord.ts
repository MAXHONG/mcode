import type {
  AssistantCoverage,
  AssistantDocument,
  AssistantReadPart,
  AssistantUnreadReason,
  EditSpot,
} from "@mcode/shared";
import type { EditGap, EditGrid } from "#src/connectors/editingData.js";

/** 一段正文、一行表格，或本机文件里的一段。key 带着内容的摘要：读过以后被改了的不算读过。 */
export interface ReadingEntry {
  key: string;
  /** 表头上面的字、空表的表头不算行数，为 0，但没有给 AI 看就不算读完。 */
  size: number;
  /** 本机文件和没有行号的表说不出位置，为 null。 */
  spot: EditSpot | null;
}

/** 读到的一部分：一张表，或整篇正文。 */
export interface LoadedPart {
  grid: string | null;
  entries: readonly ReadingEntry[];
  unread: number;
  /** 没有取回全部时的原因。 */
  problem: "row-limit" | "changing" | EditGap | null;
}

/** 行都取回来了，一共几行是准的，差的只是别的。 */
const COUNTED_PROBLEMS = new Set<LoadedPart["problem"]>([null, "too-wide", "pictures-unchecked"]);

/** 交给 AI 的，或程序逐行算过的几处。 */
export interface Given {
  document: number;
  part: string;
  keys: readonly string[];
  /** 只由程序算过，没有给 AI 看。 */
  counted: boolean;
}

interface Part {
  grid: string | null;
  loaded: LoadedPart | null;
  problem: AssistantUnreadReason | null;
  /** 太长，程序没有再往后读。 */
  isCut: boolean;
  /** 读过的；其中现在看不到的，就是被后来读的挤出去了。 */
  seen: Set<string>;
}

interface Recorded {
  unit: AssistantCoverage["unit"];
  /** 有几部分是 not-authorized 时，缺的是哪一项。 */
  grant: string | null;
  parts: Map<string, Part>;
  pieces: AssistantCoverage["pieces"];
  fetched: AssistantCoverage["fetched"];
}

/** 正文和本机文件只有一部分，用它当编号。 */
export const WHOLE_PART = "";

/** 还没有读过的一篇。 */
export const nothingRead = ({
  kind,
  isOnline,
}: Pick<AssistantDocument, "kind"> & { isOnline: boolean }): AssistantCoverage => ({
  unit: isOnline && kind !== "text" ? "rows" : "chars",
  read: 0,
  total: null,
  complete: false,
  unread: 0,
  parts: [],
  pieces: null,
  fetched: null,
});

/** 没有打开的一篇，不知道是表格还是文字。 */
export const notOpened = (reason: AssistantUnreadReason): AssistantCoverage => ({
  ...nothingRead({ kind: "text", isOnline: true }),
  parts: [partCoverage({ ...newPart(null), problem: reason }, [])],
});

export const sizeOf = (text: string) => text.replace(/\s+/gu, "").length;

/**
 * 每一篇读到了多少。取回来的不算，交给 AI、它回应过、现在还看得到的才算，所以这里记着每条工具结果里有哪几处：
 * 结果因为太长被换成“已省略”以后，对应的几处自然不再算。
 */
export class ReadingRecord {
  private readonly documents = new Map<number, Recorded>();
  private readonly given = new WeakMap<object, readonly Given[]>();
  /** 正在做的这一次工具调用给出去的。 */
  private giving: Given[] = [];
  /** 分段读的时候 AI 已经看过、记成要点的；放进对话、AI 又回应过以后，改由那条消息算。 */
  private noted: Given[] = [];
  private readonly saved = new Map<number, string>();

  /** 新的一轮从对话里还留着的算起。isHeld 是这一篇缺的那一项现在有没有：补上了的不再写要授权。 */
  begin(isHeld: (document: number, grant: string) => boolean): void {
    this.giving = [];
    this.noted = [];
    for (const [document, recorded] of this.documents) {
      recorded.pieces = null;
      recorded.fetched = null;
      for (const part of recorded.parts.values()) part.seen.clear();
      if (!recorded.grant || !isHeld(document, recorded.grant)) continue;
      recorded.grant = null;
      for (const part of recorded.parts.values())
        if (part.problem === "not-authorized") part.problem = null;
    }
  }

  /** 图片、附件这些读不出的地方，已经知道的有几处。 */
  unreadIn(document: number): number {
    const parts = this.documents.get(document)?.parts.values() ?? [];
    return [...parts].reduce((total, { loaded }) => total + (loaded?.unread ?? 0), 0);
  }

  /** 有哪几张表。已经没有了的去掉。 */
  outline(
    document: number,
    grids: ReadonlyArray<Pick<EditGrid, "id" | "name" | "unsupported">>,
  ): void {
    const recorded = this.of(document, "rows");
    const parts = grids.map(({ id, name, unsupported }) => {
      const known = recorded.parts.get(id) ?? newPart(name);
      const problem = unsupported ? ("unsupported" as const) : known.problem;
      return [id, { ...known, grid: name, problem }] as const;
    });
    recorded.parts = new Map(parts);
  }

  load(document: number, unit: AssistantCoverage["unit"], id: string, loaded: LoadedPart): void {
    const { parts } = this.of(document, unit);
    parts.set(id, { ...newPart(loaded.grid), loaded, problem: loaded.problem });
  }

  /** 这一篇读不了；已经知道有哪几部分时，记在还没有读到的那几部分上。 */
  fail(
    document: number,
    unit: AssistantCoverage["unit"],
    reason: AssistantUnreadReason,
    grant: string | null = null,
  ): void {
    const recorded = this.of(document, unit);
    const { parts } = recorded;
    recorded.grant = grant;
    if (parts.size === 0) parts.set(WHOLE_PART, newPart(null));
    for (const part of parts.values()) if (!part.loaded) part.problem = reason;
  }

  cut(document: number, id: string): void {
    const part = this.documents.get(document)?.parts.get(id);
    if (part) part.isCut = true;
  }

  pieces(document: number, pieces: AssistantCoverage["pieces"]): void {
    const recorded = this.documents.get(document);
    if (recorded) recorded.pieces = pieces;
  }

  fetched(document: number, fetched: AssistantCoverage["fetched"]): void {
    const recorded = this.documents.get(document);
    if (recorded) recorded.fetched = fetched;
  }

  give(given: Given): void {
    this.giving.push(given);
  }

  note(given: readonly Given[]): void {
    this.noted.push(...given);
  }

  /** 这一篇的要点放进这一次的工具结果。 */
  giveNotes(document: number): void {
    this.giving.push(...this.noted.filter((given) => given.document === document));
  }

  /** AI 回应过了，对话里的它都看过。 */
  answered(): void {
    this.noted = [];
    for (const recorded of this.documents.values()) recorded.fetched = null;
  }

  /** 工具结果做成了一条消息。 */
  attach(message: object): void {
    if (this.giving.length > 0) this.given.set(message, this.giving);
    this.giving = [];
  }

  /** 读过、试过的几篇各读了多少；没有碰过的不在里面。 */
  coverage(messages: readonly object[]): Map<number, AssistantCoverage> {
    const given = [...messages.flatMap((message) => this.given.get(message) ?? []), ...this.noted];
    return new Map(
      [...this.documents].map(([number, recorded]) => [
        number,
        coverageOf(
          recorded,
          given.filter(({ document }) => document === number),
        ),
      ]),
    );
  }

  /** 和上次保存的不一样的几篇。 */
  changed(messages: readonly object[]): Array<{ document: number; coverage: string }> {
    return [...this.coverage(messages)].flatMap(([document, value]) => {
      const coverage = JSON.stringify(value);
      if (this.saved.get(document) === coverage) return [];
      this.saved.set(document, coverage);
      return [{ document, coverage }];
    });
  }

  private of(document: number, unit: AssistantCoverage["unit"]): Recorded {
    const known = this.documents.get(document);
    if (known) return known;
    const added: Recorded = { unit, grant: null, parts: new Map(), pieces: null, fetched: null };
    this.documents.set(document, added);
    return added;
  }
}

const newPart = (grid: string | null): Part => ({
  grid,
  loaded: null,
  problem: null,
  isCut: false,
  seen: new Set(),
});

function coverageOf(
  { unit, grant, parts, pieces, fetched }: Recorded,
  given: readonly Given[],
): AssistantCoverage {
  const read = [...parts].map(([id, part]) =>
    partCoverage(
      part,
      given.filter((entry) => entry.part === id),
    ),
  );
  const sum = (count: (part: AssistantReadPart) => number) =>
    read.reduce((total, part) => total + count(part), 0);
  const unread = sum((part) => part.unread);
  return {
    unit,
    read: sum((part) => part.read),
    total:
      read.length > 0 && read.every(({ total }) => total !== null)
        ? sum((part) => part.total!)
        : null,
    complete: read.length > 0 && unread === 0 && read.every(({ complete }) => complete),
    unread,
    parts: read,
    pieces,
    fetched,
    ...(grant && read.some(({ reason }) => reason === "not-authorized") ? { grant } : {}),
  };
}

function partCoverage(part: Part, given: readonly Given[]): AssistantReadPart {
  const { grid, loaded, problem, isCut } = part;
  if (!loaded)
    return {
      grid,
      read: 0,
      counted: 0,
      total: null,
      complete: false,
      unread: 0,
      until: null,
      reason: problem ?? (isCut ? "too-long" : "not-read"),
    };
  const keys = (counted: boolean) =>
    new Set(given.flatMap((entry) => (entry.counted === counted ? entry.keys : [])));
  const [shown, computed] = [keys(false), keys(true)];
  const isRead = ({ key }: ReadingEntry) => shown.has(key) || computed.has(key);
  const { entries } = loaded;
  const total = (chosen: readonly ReadingEntry[]) =>
    chosen.reduce((count, { size }) => count + size, 0);
  const seen = entries.filter(isRead);
  const isTooLong = isCut || entries.some((entry) => part.seen.has(entry.key) && !isRead(entry));
  for (const { key } of seen) part.seen.add(key);
  const isAllRead = seen.length === entries.length;
  const complete = isAllRead && loaded.problem === null;
  // 行都看过了，差的是后面的列或图片，说“读到第几行”反而不对。
  const isStopped = !isAllRead || !COUNTED_PROBLEMS.has(loaded.problem);
  const isFromStart = isStopped && entries.slice(0, seen.length).every(isRead);
  return {
    grid,
    read: total(seen),
    counted: total(seen.filter(({ key }) => !shown.has(key))),
    total: COUNTED_PROBLEMS.has(loaded.problem) ? total(entries) : null,
    complete,
    unread: loaded.unread,
    until: isFromStart ? (seen.at(-1)?.spot ?? null) : null,
    // 取回来的都看过了，差的是没有取回来的。
    reason: complete ? null : isAllRead ? problem : isTooLong ? "too-long" : "not-read",
  };
}
