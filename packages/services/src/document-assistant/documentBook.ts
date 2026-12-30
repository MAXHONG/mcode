import type { EditableKind, EditAccess } from "@mcode/shared";
import type { EditingAccountRef } from "#src/connectors/editing.js";
import type {
  ConnectorDocumentRef,
  DocumentComment,
  EditAbilities,
  TextBlock,
} from "#src/connectors/editingData.js";
import type { GridSnapshot, LabeledRow } from "./gridSnapshot.js";
import { Labels, type Latest, plainRef } from "./labels.js";
import { ToolInputError } from "./toolInput.js";

/** 任务里打开过的一篇。online 为 null 的是资料库里的资料，只能读。 */
export interface OpenDocument {
  number: number;
  title: string;
  kind: EditableKind;
  libraryId: string | null;
  online: OnlineDocument | null;
}

export interface OnlineDocument {
  account: EditingAccountRef;
  ref: ConnectorDocumentRef;
  abilities: EditAbilities;
  canEdit: EditAccess;
  canComment: EditAccess;
  /** 所有者禁止复制或下载：不读，也不改。 */
  restricted: boolean;
}

/** 平台上的那一篇；资料库里的资料没有。 */
export function requireOnline({ online, number }: OpenDocument): OnlineDocument {
  if (!online) throw new ToolInputError(`文档 ${number} 是资料库里的资料，只能读，不能改。`);
  return online;
}

export interface LabeledBlock {
  label: string;
  block: TextBlock;
}

export interface LabeledComment {
  label: string;
  comment: DocumentComment;
  /** 按记录查评论的表里，是哪一行的评论。 */
  row: CommentRow | null;
}

export interface CommentRow {
  gridId: string;
  rowId: string;
  /** 给模型看的行号。 */
  label: string;
}

/** 一次找出来的几行，之后可以整批用。 */
interface Selection {
  label: string;
  document: number;
  gridId: string;
  rows: LabeledRow[];
}

export interface TextSnapshot {
  blocks: LabeledBlock[];
  /** 读到底了；其中读不出文字的图片不算没读完。 */
  complete: boolean;
}

/**
 * 一个任务读到的内容和给模型看的编号，只在内存里。每次重新接手、每次写过之后，读到的内容都作废重读；
 * 编号留着，模型之前说过的“第 12 行”仍指着当时那一行。
 */
export class DocumentBook {
  readonly documents = new Map<number, OpenDocument>();
  readonly selections = new Map<string, Selection>();
  /** 内容给模型看过的资料的标题，计划卡片上要列出来。 */
  readonly sources = new Map<string, string>();
  /** 查资料时见过的，编号 → 资料库里的 id；打开以后才算进任务的文档。 */
  readonly found = new Map<string, string>();

  readonly texts = new Map<number, TextSnapshot>();
  readonly grids = new Map<string, GridSnapshot>();
  readonly comments = new Map<number, LabeledComment[]>();

  private readonly blockLabels = new Map<number, Labels<TextBlock>>();
  private readonly rowLabels = new Map<string, Labels<LabeledRow>>();
  private readonly commentLabels = new Labels<LabeledComment & { document: number }>();
  /** 评论的人只给模型看“评论人 1”。 */
  private readonly people = new Map<string, string>();
  private readonly commentNumbers = new Map<string, string>();
  private selectionCount = 0;
  private foundCount = 0;

  /** 读到的内容可能已经不是现在的样子了。 */
  forget(number?: number): void {
    if (number === undefined) {
      this.texts.clear();
      this.grids.clear();
      this.comments.clear();
      return;
    }
    this.texts.delete(number);
    this.comments.delete(number);
    for (const key of this.grids.keys()) if (key.startsWith(`${number} `)) this.grids.delete(key);
  }

  labelBlocks(number: number, blocks: readonly TextBlock[], latest: Latest): LabeledBlock[] {
    const labels = getOrAdd(this.blockLabels, number, () => new Labels<TextBlock>());
    return blocks.map((block, index) => ({
      label: labels.add(
        `P${index + 1}`,
        { id: block.blockId, mark: block.mark, value: block },
        latest,
      ),
      block,
    }));
  }

  findBlock(number: number, label: string): LabeledBlock | null {
    const wanted = plainRef(label).toUpperCase();
    const found = this.blockLabels.get(number)?.find(wanted);
    return found ? { label: wanted, block: found.value } : null;
  }

  labelRows(
    number: number,
    gridId: string,
    rows: ReadonlyArray<LabeledRow["row"]>,
    latest: Latest,
  ): LabeledRow[] {
    const labels = getOrAdd(
      this.rowLabels,
      gridKey(number, gridId),
      () => new Labels<LabeledRow>(),
    );
    return rows.map((row, index) => {
      const place: LabeledRow = { label: "", row };
      place.label = labels.add(
        row.row === null ? `#${index + 1}` : String(row.row),
        { id: row.rowId, mark: row.mark, value: place },
        latest,
      );
      return place;
    });
  }

  /** 没有行号的表用 #12 这样的编号；模型漏写 # 也认得。 */
  findRow(number: number, gridId: string, label: string): LabeledRow | null {
    const labels = this.rowLabels.get(gridKey(number, gridId));
    const wanted = plainRef(label);
    return (labels?.find(wanted) ?? labels?.find(`#${wanted}`))?.value ?? null;
  }

  labelComments(
    document: number,
    comments: ReadonlyArray<Omit<LabeledComment, "label">>,
    latest: Latest,
  ): LabeledComment[] {
    return comments.map((entry) => {
      const { id, mark } = entry.comment;
      const base = getOrAdd(
        this.commentNumbers,
        `${document} ${id}`,
        () => `C${this.commentNumbers.size + 1}`,
      );
      const value = { ...entry, label: "", document };
      value.label = this.commentLabels.add(base, { id, mark, value }, latest);
      return value;
    });
  }

  findComment(document: number, label: string): LabeledComment | null {
    const found = this.commentLabels.find(plainRef(label).toUpperCase())?.value;
    return found?.document === document ? found : null;
  }

  addSelection(selection: Omit<Selection, "label">): Selection {
    const label = `S${(this.selectionCount += 1)}`;
    const added = { ...selection, label };
    this.selections.set(label, added);
    return added;
  }

  addFound(libraryId: string): string {
    for (const [label, id] of this.found) if (id === libraryId) return label;
    const label = `L${(this.foundCount += 1)}`;
    this.found.set(label, libraryId);
    return label;
  }

  /** 平台没有给作者时为“有人”。 */
  personLabel({ author, mine }: { author: string | null; mine: boolean | null }): string {
    if (mine) return "本人";
    if (author === null) return "有人";
    return getOrAdd(this.people, author, () => `评论人${this.people.size + 1}`);
  }
}

export const gridKey = (number: number, gridId: string) => `${number} ${gridId}`;

function getOrAdd<Key, Value>(map: Map<Key, Value>, key: Key, create: () => Value): Value {
  const known = map.get(key);
  if (known !== undefined) return known;
  const added = create();
  map.set(key, added);
  return added;
}
