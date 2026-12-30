const NEWLINE = 0x0a;

/** 把标准输出切成一行一行。一行超过上限时报告一次，之后的内容全部丢掉。 */
export class LineSplitter {
  private parts: Buffer[] = [];
  private bytes = 0;
  private overflowed = false;

  constructor(
    private readonly maxBytes: number,
    private readonly onLine: (line: string) => void,
    private readonly onOverflow: () => void,
  ) {}

  push(chunk: Buffer): void {
    let from = 0;
    while (!this.overflowed) {
      const end = chunk.indexOf(NEWLINE, from);
      const part = chunk.subarray(from, end === -1 ? undefined : end);
      this.bytes += part.length;
      if (this.bytes > this.maxBytes) {
        this.overflowed = true;
        this.parts = [];
        this.onOverflow();
        return;
      }
      this.parts.push(part);
      if (end === -1) return;
      const line = Buffer.concat(this.parts, this.bytes).toString("utf8");
      this.parts = [];
      this.bytes = 0;
      from = end + 1;
      if (line.trim()) this.onLine(line);
    }
  }
}
