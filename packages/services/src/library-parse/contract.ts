import type { LibraryFileFormat, LibraryIssue } from "@mcode/shared";

/**
 * library-parse 对外契约：把一份输入（本机文件或内存内容）解析成带出处的段落和表格。
 *
 * 定位符（anchor）语法，全部从 1 开始：
 * - docx：`p:14`（第 14 段）、`t:2`（第 2 个表格）、`t:2/r3`（该表第 3 行）
 * - pdf：`page:5`、`page:5#3`（第 5 页第 3 段）
 * - xlsx：`Sheet1!A2:F41`（一段行）、`Sheet1!A7:F7`（一行）；含空格或特殊字符的表名加单引号
 * - csv：`L12-L18`（一段行）、`L12`（一行）
 * - markdown / text / html：`L12`、`L12-L18`（源文件行号）；表格行 `L20`
 *
 * 同一位置拆成几块时的写法见 CONTRACT.md。
 */
export interface ParsedBlock {
  /** 在同一份文档内唯一。 */
  anchor: string;
  kind: "heading" | "text" | "list" | "table";
  /** 标题级别 1–9；非标题为 null。 */
  level: number | null;
  /** 所在章节的标题路径；标题块自身不包含在内。 */
  headingPath: string[];
  /** 完整文字，不截断；表格写成 Markdown 表格。 */
  text: string;
}

export interface ParsedTableRow {
  anchor: string;
  /** 与 columns 等长；日期单元格写成 YYYY-MM-DD，带时间时为 YYYY-MM-DD HH:mm。 */
  cells: string[];
  /** 在 Excel 里是隐藏的行；内容照常读取。 */
  hidden?: boolean;
  /** 列号 → 表里存的数。只列和 cells 里显示的不是同一个数的，合计和比大小用它。 */
  raw?: Readonly<Record<number, number>>;
}

export interface ParsedTable {
  /** xlsx 为工作表名；其他格式为“表格 1”这样的序号。 */
  name: string;
  /** 所在章节；xlsx、csv 为空数组。 */
  headingPath: string[];
  columns: string[];
  rows: ParsedTableRow[];
  /** 超出行、列或单元格上限时为 true。 */
  truncated: boolean;
}

export interface ParsedDocument {
  format: LibraryFileFormat;
  /** 文档自带的标题；没有时为 null，由调用方用文件名。 */
  title: string | null;
  blocks: ParsedBlock[];
  /** xlsx、csv 的工作表，以及其他格式正文里的表格；供按条件统计使用。 */
  tables: ParsedTable[];
  charCount: number;
  /** 解析成功但内容不全的原因，例如 content-truncated。 */
  warnings: LibraryIssue[];
}

/** 已经读成文字的一张工作表。行列下标从 0 开始。 */
export interface ParseSheet {
  name: string;
  /** 列名已知时给出，每一行都是记录；不给就从内容里找表头。 */
  columns?: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
  /** 每行的真实行号，从 1 开始；不给按 1..n。定位符用它。 */
  rowNumbers?: readonly number[];
  /** 合并区域，两端都包含。 */
  merges?: ReadonlyArray<{ top: number; bottom: number; left: number; right: number }>;
  hiddenRows?: readonly number[];
  hidden?: boolean;
  /** 来源没有读全。 */
  truncated: boolean;
}

export type LibraryParseSource =
  /** 本机绝对路径。 */
  | { filePath: string; format: LibraryFileFormat }
  /** 整份文件的内容；会转移给解析线程，调用之后不能再使用。 */
  | { bytes: Uint8Array; format: LibraryFileFormat }
  /** 在线表格；结果的 format 是 xlsx。 */
  | { sheets: readonly ParseSheet[] };

export type LibraryParseInput = LibraryParseSource & {
  /** 来源已经知道读不出文字的部分有几处，合进 parts-unread。 */
  unreadParts?: number;
  signal?: AbortSignal;
};

export interface LibraryParser {
  /**
   * 解析一份输入。只读、不写缓存、不联网、不执行文档里的脚本或公式。
   * 失败抛 LibraryError：file-not-found、file-unreadable、file-too-large、file-empty、
   * format-legacy、file-encrypted、file-corrupt、needs-ocr、parse-timeout；取消时抛 signal.reason。
   * 同时只解析一份，其余排队；解析线程崩溃或超时后下一次调用会重新启动。
   */
  parse(input: LibraryParseInput): Promise<ParsedDocument>;
  /** 停止解析线程；未完成的调用以 interrupted 失败。可重复调用。 */
  dispose(): Promise<void>;
}

export interface LibraryParserOptions {
  /** 打包后的解析线程文件；由装配处提供，不在本模块里猜路径。 */
  workerUrl: URL;
  timeoutMs?: number;
  maxMemoryMb?: number;
}
