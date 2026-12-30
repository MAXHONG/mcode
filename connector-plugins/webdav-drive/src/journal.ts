import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FolderListing } from "./client.js";
import type { RemotePath } from "./remotePath.js";

const FOLDER = "listing";
/** 服务器限流一次可能要等半小时，大网盘要分几段才列得完。再久的就重新列。 */
const MAX_AGE_MS = 6 * 60 * 60_000;

interface JournalEntry {
  readAt: number;
  listing: FolderListing;
}

/**
 * 一次没列完的目录存在私有目录里，下次接着列，不从头再来：坚果云限制每半小时的请求次数，每个
 * 文件夹要一次请求，文件夹多的网盘从头列永远列不完。列完就删掉。Mcode 会收回闲置的进程，
 * 所以只放在内存里不够。
 */
export class ListingJournal {
  private constructor(
    private readonly file: string,
    private readonly entries: Map<RemotePath, JournalEntry>,
  ) {}

  static async open(directory: string, source: RemotePath): Promise<ListingJournal> {
    const name = createHash("sha256").update(source).digest("hex").slice(0, 32);
    const file = join(directory, FOLDER, `${name}.json`);
    const entries = await readEntries(file);
    return new ListingJournal(file, entries);
  }

  get(folder: RemotePath): FolderListing | undefined {
    return this.entries.get(folder)?.listing;
  }

  add(folder: RemotePath, listing: FolderListing): void {
    this.entries.set(folder, { readAt: Date.now(), listing });
  }

  /** 先写好再改名：中途被结束时不留半个文件。存不下来只是下次从头列，不算失败。 */
  async save(): Promise<void> {
    const draft = `${this.file}.${randomUUID()}`;
    try {
      await mkdir(join(this.file, ".."), { recursive: true, mode: 0o700 });
      await writeFile(draft, JSON.stringify([...this.entries]), { mode: 0o600 });
      await rename(draft, this.file);
    } catch {
      await rm(draft, { force: true }).catch(() => undefined);
    }
  }

  async clear(): Promise<void> {
    await rm(this.file, { force: true }).catch(() => undefined);
  }
}

async function readEntries(file: string): Promise<Map<RemotePath, JournalEntry>> {
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as Array<[RemotePath, JournalEntry]>;
    const oldest = Date.now() - MAX_AGE_MS;
    return new Map(saved.filter(([, entry]) => entry.readAt > oldest));
  } catch {
    // 没有上次的进度，或者读不出来：从头列。
    return new Map();
  }
}
