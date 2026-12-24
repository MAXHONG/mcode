/** 一处和当时的内容。 */
export interface Seen {
  id: string;
  mark: string;
}

/** 自己写过的，换成写完以后的；没有写过的原样返回。 */
export type Latest = (seen: Seen) => Seen;

interface Labelled<T> extends Seen {
  value: T;
}

const isSame = (left: Seen, right: Seen) => left.id === right.id && left.mark === right.mark;

/**
 * 给模型看的编号，对应读到时的那一处和当时的内容。被别人改过、挪过以后重新读到，就换一个带“~2”的编号，原来的
 * 编号仍指着原来那一处：上面插过行以后，模型照着旧列表说的“第 12 行”不会变成另一行。自己写过的不换。
 */
export class Labels<T> {
  private readonly places = new Map<string, Labelled<T>>();

  /** base 是最想用的写法，例如行号。 */
  add(base: string, place: Labelled<T>, latest: Latest): string {
    for (let turn = 1; ; turn += 1) {
      const label = turn === 1 ? base : `${base}~${turn}`;
      const known = this.places.get(label);
      if (known && !isSame(known, place) && !isSame(latest(known), place)) continue;
      this.places.set(label, place);
      return label;
    }
  }

  find(label: string): Labelled<T> | null {
    return this.places.get(label) ?? null;
  }
}

/** 模型常把编号连括号、空格或“第…行”一起抄回来。 */
export function plainRef(label: string): string {
  return label.normalize("NFKC").replace(/^[[【(\s第]+|[\]】)\s行条段]+$/gu, "");
}
