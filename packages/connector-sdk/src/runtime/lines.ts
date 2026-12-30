const NEWLINE = 0x0a;

/** 把字节流切成行。超长的一行整行丢掉并通知一次，后面的行照常。 */
export class LineSplitter {
  private chunks: Buffer[] = [];
  private size = 0;
  private skipping = false;

  constructor(
    private readonly maxLineBytes: number,
    private readonly onLine: (line: string) => void,
    private readonly onTooLong: () => void,
  ) {}

  push(data: Buffer): void {
    let from = 0;
    for (let at = data.indexOf(NEWLINE); at !== -1; at = data.indexOf(NEWLINE, from)) {
      this.append(data.subarray(from, at));
      this.finishLine();
      from = at + 1;
    }
    this.append(data.subarray(from));
  }

  private append(part: Buffer): void {
    if (this.skipping || part.length === 0) return;
    this.size += part.length;
    if (this.size <= this.maxLineBytes) {
      this.chunks.push(part);
      return;
    }
    this.skipping = true;
    this.chunks = [];
    this.onTooLong();
  }

  private finishLine(): void {
    const line = this.skipping ? "" : Buffer.concat(this.chunks).toString("utf8").trim();
    this.chunks = [];
    this.size = 0;
    this.skipping = false;
    if (line) this.onLine(line);
  }
}
