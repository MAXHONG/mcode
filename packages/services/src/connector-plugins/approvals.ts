import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ConnectorDescriptor } from "@mcode/shared";
import { atomicWritePrivateTextFile, backupCorruptFile, withFileLock } from "@mcode/shared/node";
import { z } from "zod";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { isMissing } from "./packageFiles.js";

const FILE_VERSION = 1;

/** 用户对一个连接器的决定，以及当时看到的是什么。 */
const approvalSchema = z.object({
  /**
   * uninstalled：插件卸载了，重新安装后要重新允许。记录留着，账号和文档还要显示产品的名字。
   * stopped：允许过，后来市场要求停用 digest 这一份。
   */
  decision: z.enum(["allowed", "declined", "uninstalled", "stopped"]),
  digest: z.string(),
  version: z.string(),
  author: z.string().nullable(),
  /** 市场地址的摘要。 */
  origin: z.string().nullable(),
  /** 插件装在哪里的摘要。换了插件目录的 Mcode 看不到它，不能因此当作卸载。 */
  location: z.string(),
  grants: z.array(z.object({ id: z.string(), feature: z.string() })),
  hosts: z.array(z.string()),
  /** 说过会把检索词发给平台自己的搜索。 */
  search: z.boolean(),
  /** 用户做决定的时间；之后 Mcode 自己改记录时不变。 */
  decidedAt: z.number(),
  pluginName: z.string(),
  /** 决定的时候，装好的程序已经被改过。 */
  modified: z.boolean().optional(),
  /** 插件停用或卸载之后，还要能显示账号和文档属于哪个产品。只有写进来时校验过的才会存。 */
  descriptor: z.custom<ConnectorDescriptor>((value) => typeof value === "object" && value !== null),
});

export type Approval = z.infer<typeof approvalSchema>;
export type Approvals = ReadonlyMap<string, Approval>;

const fileSchema = z.object({
  version: z.literal(FILE_VERSION),
  connectors: z.record(z.string(), approvalSchema),
});

/** 允许记录的唯一读写处。没有记录就是没有允许过。 */
export class ApprovalStore {
  constructor(
    /** 用户可以更换数据目录，因此每次用到时再求值。 */
    readonly path: () => string,
    private readonly logger: ServiceLogger,
  ) {}

  async read(): Promise<Approvals> {
    const path = this.path();
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if (isMissing(error)) return new Map();
      throw error;
    }
    const parsed = parse(text);
    if (parsed) return new Map(Object.entries(parsed.connectors));
    // 读不懂就当作没有允许过，留一份备份；用户重新确认时会覆盖原文件。
    this.logger.warn(undefined, "connector plugin approvals are unreadable, asking again");
    await backupCorruptFile(path).catch(() => undefined);
    return new Map();
  }

  /** 几个 Mcode 进程会同时改：锁内重读，改完一次替换。change 返回 false 表示不用写。 */
  async update(change: (approvals: Map<string, Approval>) => boolean): Promise<void> {
    const path = this.path();
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await withFileLock(path, async () => {
      const approvals = new Map(await this.read());
      if (!change(approvals)) return;
      const content = { version: FILE_VERSION, connectors: Object.fromEntries(approvals) };
      await atomicWritePrivateTextFile(path, `${JSON.stringify(content, null, 2)}\n`);
    });
  }
}

function parse(text: string): z.infer<typeof fileSchema> | null {
  try {
    return fileSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
