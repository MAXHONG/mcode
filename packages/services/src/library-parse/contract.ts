import type { LibraryFileFormat, LibraryIssue } from "@mcode/shared";

/**
 * library-parse 对外契约：把一个本机文件解析成带出处的段落和表格。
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

export interface LibraryParseInput {
  /** 本机绝对路径。 */
  filePath: string;
  format: LibraryFileFormat;
  signal?: AbortSignal;
}

export interface LibraryParser {
  /**
   * 解析一个文件。只读、不写缓存、不联网、不执行文档里的脚本或公式。
   * 失败抛 LibraryError：file-not-found、file-unreadable、file-too-large、file-empty、
   * format-legacy、file-encrypted、file-corrupt、needs-ocr、parse-timeout；取消时抛 signal.reason。
   * 同时只解析一个文件，其余排队；解析线程崩溃或超时后下一次调用会重新启动。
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
