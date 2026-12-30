/** 太短的值会和普通文字撞上，不当作秘密查找。 */
const MIN_CHARS = 6;

/** 记住这次用到的密码和令牌：打印之前遮住，并检查它们有没有跑到不该去的地方。 */
export class Redactor {
  private readonly values = new Set<string>();

  add(value: unknown): void {
    if (typeof value === "string") {
      if (value.length >= MIN_CHARS) this.values.add(value);
    } else if (typeof value === "object" && value !== null) {
      for (const item of Object.values(value)) this.add(item);
    }
  }

  found(text: string): boolean {
    return [...this.values].some((value) => text.includes(value));
  }

  clean(text: string): string {
    // 从长到短：短的可能是长的一部分，先换掉短的会露出剩下的。
    const longestFirst = [...this.values].sort((left, right) => right.length - left.length);
    return longestFirst.reduce((result, value) => result.replaceAll(value, "***"), text);
  }
}
