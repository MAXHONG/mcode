import type {
  LibraryDocument,
  LibraryFacet,
  LibraryIssueCode,
  LibraryListInput,
  LibraryListResult,
  LibraryModelRef,
  LibraryPoint,
  LibraryRule,
  LibrarySettings,
  LibraryUnauthorized,
  McodeWorkspaceGenerateTextResult,
  McodeWorkspaceModelMessage,
  McodeWorkspaceModelTool,
} from "@mcode/shared";
import type { RemoteDocumentRef } from "./remote.js";

/** 按条件筛选的公共部分；日期为 YYYY-MM-DD 闭区间，部门按包含关系匹配。 */
export interface LibraryScope {
  from?: string | null;
  to?: string | null;
  department?: string | null;
  documentIds?: readonly string[];
}

export interface LibraryPointQuery extends LibraryScope {
  /** 关键词；match 为 all 时要求全部命中。要点文字、章节、文档标题和关键词都参与匹配。 */
  terms?: readonly string[];
  match?: "all" | "any";
  limit: number;
  offset?: number;
}

export interface LibraryPointHit {
  point: LibraryPoint;
  document: LibraryDocument;
}

export interface LibraryPointResult {
  /** 要点文字或章节直接命中关键词的排在前面，其次是只有文档标题或关键词命中的。 */
  items: LibraryPointHit[];
  total: number;
  /** total 里直接命中的数量；没有关键词时等于 total。 */
  direct: number;
  /** 没有日期、因此没有算进日期范围的数量；其中也包括没有写部门的。 */
  undated: number;
  /** 其他条件都符合，但要点和文档都没有写部门，因此没有算进该部门的数量。 */
  noDepartment: number;
  /** 按部门筛选时，total 里各种部门写法的数量；没有按部门筛选时为空。 */
  departments: LibraryFacet[];
  /** 部门写法一共有几种，departments 不一定列全。 */
  departmentCount: number;
  /** 范围内的表格文件。它们的要点只说明表头和行数，每一行的内容不在要点里。 */
  spreadsheets: { total: number; documents: LibraryDocument[] };
}

export interface LibraryDocumentPage extends LibraryListResult {
  /** 其他条件都符合，只因卡片上没有日期、部门或类型而没有算进去的数量。 */
  unknown: number;
  /** 标题符合、但读不到的数量，不在 total 里；没有关键词时为 0。 */
  noAccess: number;
  /** noAccess 里只差授权的数量。 */
  unauthorized: number;
  /** unauthorized 里知道差哪一项、用户自己就能补的数量；其余的可能要公司的管理员开通。 */
  grantable: number;
}

export interface LibraryOriginalHit {
  documentId: string;
  anchor: string;
  section: string | null;
  /** 同一位置的长文字里有几处命中时逐处列出，各有自己的摘录；第一处带表头和同一行的其他单元格。 */
  passages: LibraryOriginalPassage[];
}

export interface LibraryOriginalPassage {
  text: string;
  /** 给用户看的摘录；每一行都在原文里连续出现，之后还能核对到。 */
  quote: string;
  /** text 里包含几处命中；一处是一行、一句或表格的一行。 */
  matches: number;
}

export interface LibraryOriginalSearchResult {
  hits: LibraryOriginalHit[];
  /** 已在原文里查过的文档和其中命中的总处数，hits 不一定列全；incomplete 表示原文有读不出的部分。 */
  scanned: Array<{ documentId: string; total: number; incomplete: boolean }>;
  /** 打不开原文的文档。 */
  unreadableIds: string[];
  /** 所在的平台现在连不上（断网、没登录、限流），因此没有查的在线文档。 */
  offlineIds: string[];
  /** 因数量或时间上限没有查的文档数。 */
  remaining: number;
}

export interface LibrarySectionInput {
  documentId: string;
  /** 不传时从文档开头读。 */
  anchor?: string | null;
  maxChars: number;
}

export interface LibrarySectionText {
  document: LibraryDocument;
  section: string | null;
  /** 每段带定位符，供模型引用；各段可能属于不同的小节。 */
  blocks: Array<{ anchor: string; section: string | null; text: string }>;
  /** 后面还有内容时，下一段的定位符。 */
  nextAnchor: string | null;
  /** 原文里有读不出的部分，例如图片、扫描页。 */
  incomplete: boolean;
}

export interface LibraryTableFilter {
  column: string;
  op:
    | "equals"
    | "one-of"
    | "contains"
    | "not-equals"
    | "not-contains"
    | "date-range"
    | "at-least"
    | "at-most"
    | "empty"
    | "not-empty";
  /** date-range 时为开始日期。 */
  value?: string;
  /** 只用于 one-of：等于其中一个就算。 */
  values?: readonly string[];
  /** date-range 的结束日期。 */
  to?: string;
}

export interface LibraryTableQuery {
  documentId: string;
  /** 工作表名。不传时按用到的列名选；没有用到任何列时取第一个表，有几个表都符合时报错。 */
  table?: string | null;
  filters: readonly LibraryTableFilter[];
  /** 按某一列分组计数。 */
  groupBy?: string | null;
  /** 把符合条件的行里这几列的数加起来；有分组时每组也加。 */
  sum?: readonly string[];
  limit: number;
}

/** 一列的合计。没有填的、带其他文字认不出来的、百分数和编号都不加，数量单独列出。 */
export interface LibraryColumnSum {
  column: string;
  total: number;
  added: number;
  blank: number;
  unrecognized: number;
  /** 有的格子显示时四舍五入过，加的是表里存的数，和照着显示的加会差一点。 */
  fromStored?: true;
}

export interface LibraryTableResult {
  document: LibraryDocument;
  table: string;
  columns: string[];
  /** 该文档里可用的其他表，供模型改选。 */
  tables: Array<{ name: string; columns: string[]; rowCount: number }>;
  /** 各个条件和分组实际用到的列，写法可能与传入的不同。 */
  filterColumns: string[];
  groupColumn: string | null;
  /** 符合条件的行数，由程序统计。 */
  matched: number;
  /** 日期或数字条件遇到识别不了的内容（例如“待定”“11月5日”），因此没有算进去的行数。 */
  unrecognized: number;
  /** 日期或数字条件要用的单元格没有填写，因此没有算进去的行数。 */
  blank: number;
  /** matched 里有多少行在 Excel 里是隐藏的，用户打开文件看不到。 */
  hidden: number;
  /** 记录的行数，不含合计行。 */
  rowCount: number;
  rows: Array<{ anchor: string; cells: string[] }>;
  /** “合计”“小计”行不是记录，单独列出前几行。 */
  summaryCount: number;
  summaryRows: Array<{ anchor: string; cells: string[] }>;
  /** 顺序和 LibraryTableQuery.sum 一样。 */
  sums: LibraryColumnSum[];
  /** totals 是这一组里各列的合计，顺序和 sums 一样。 */
  groups: Array<{ value: string; count: number; totals: number[] }>;
  /** 这张表没有读全，上面的数量只是读到的那部分。 */
  truncated: boolean;
  /** 这份文档里有读不出的部分，例如图片，或没有读全的嵌入表格。 */
  incomplete: boolean;
}

export interface LibraryCoverageDetail {
  documents: number;
  /** 不含只登记了标题的。 */
  notReadyIds: string[];
  missingIds: string[];
  changedIds: string[];
  /** 只登记了标题、还没有整理的在线文档。 */
  listed: number;
  /** 读不到的在线文档，包括 unauthorized 里的。 */
  noAccess: number;
  /** 本人能看、只是还没有授权 Mcode 读的，按账号和缺的授权分开。 */
  unauthorized: LibraryUnauthorized[];
  /** 现在连不上的连接器，以及因此打不开原文的文档数。 */
  offlineConnectors: string[];
  offlineDocuments: number;
}

/** 卡片上写着的部门和类型，常用的在前。 */
export interface LibraryFacets {
  departments: LibraryFacet[];
  docTypes: LibraryFacet[];
}

/** 回答问题时使用的只读查询。打开原文失败不改变文档状态以外的内容。 */
export interface LibraryCatalog {
  listDocuments(input: LibraryListInput & LibraryScope): Promise<LibraryDocumentPage>;
  /** 不存在时返回 null。 */
  getDocument(id: string): Promise<LibraryDocument | null>;
  searchPoints(query: LibraryPointQuery): Promise<LibraryPointResult>;
  /**
   * 重新打开原文，逐份按关键词查找；先查与条件最相关的文档，达到上限即停。
   * 在线文档查不完时先问平台自己的搜索，只用来决定先查哪几份；命中数都以打开原文后的统计为准。
   */
  searchOriginals(
    query: LibraryScope & {
      terms: readonly string[];
      /** 其中可以发给平台搜索的；不填就是全部，为空时不问平台。 */
      platformTerms?: readonly string[];
      limit: number;
      signal?: AbortSignal;
    },
  ): Promise<LibraryOriginalSearchResult>;
  readSection(input: LibrarySectionInput, signal?: AbortSignal): Promise<LibrarySectionText>;
  queryTable(query: LibraryTableQuery, signal?: AbortSignal): Promise<LibraryTableResult>;
  /** 摘录在当前原文的该位置附近是否仍然存在；忽略空白和全半角差异。 */
  verifyQuote(
    input: { documentId: string; anchor: string | null; quote: string },
    signal?: AbortSignal,
  ): Promise<boolean>;
  listRules(): Promise<LibraryRule[]>;
  listFacets(limit: number): Promise<LibraryFacets>;
  /** 检查原文件后返回没有算进去的文档。在线文档以登记的状态为准，不联网。 */
  checkCoverage(): Promise<LibraryCoverageDetail>;
  /** 回答完再看一次在线文档：查找期间才发现读不到的，以及从 since 起连不上、还没恢复的连接器。 */
  recheckOnline(
    since: number,
  ): Promise<Pick<LibraryCoverageDetail, "noAccess" | "unauthorized" | "offlineConnectors">>;
  /** 答案引用到的文档里，只登记了标题的排队整理；其余的不受影响。 */
  requestReading(documentIds: readonly string[]): Promise<void>;
}

/** 在线文档的编号对照，给公司文档助手用：两边存的是同一篇时，只认连接器和 remoteId。只读，不联网。 */
export interface LibraryRemoteIndex {
  /** 不是在线文档、已经移除或停止同步的不返回。 */
  locate(documentIds: readonly string[]): Promise<Map<string, RemoteDocumentRef>>;
  /** 几个账号各自登记过同一篇时，每个账号一份；没有登记过时为空。 */
  find(
    document: Pick<RemoteDocumentRef, "connector" | "remoteId">,
  ): Promise<Array<{ accountId: string; document: LibraryDocument }>>;
  /** 登记时平台给的网址和它一字不差的一篇；没有时为 null。 */
  findByUrl(url: string): Promise<LibraryDocument | null>;
}

export interface LibraryModelInfo {
  ref: LibraryModelRef;
  contextWindow: number;
  maxOutputTokens: number;
  supportsToolCall: boolean;
}

export interface LibraryModelRequest {
  /** assist：公司文档助手，和 answer 用同一个模型，单独记来源。 */
  purpose: "read" | "answer" | "assist";
  messages: McodeWorkspaceModelMessage[];
  tools?: McodeWorkspaceModelTool[];
  maxOutputTokens: number;
  timeoutMs: number;
  signal: AbortSignal;
  /** 见 private-model；不给就用最低档。 */
  thinking?: "least" | "middle";
}

/** toolCalls 和 reasoning 要原样放进下一次请求的 assistant 消息，部分思考模型缺了会拒绝请求。 */
export type LibraryModelResponse = Pick<
  McodeWorkspaceGenerateTextResult,
  "text" | "toolCalls" | "reasoning" | "finishReason"
> & { model: LibraryModelRef };

/**
 * 资料库唯一的模型出口。每次调用都重新读设置并解析模型；没有指定模型时抛 model-not-selected，
 * 不发出任何请求。失败抛 LibraryError，不附带厂商返回的原文。
 */
export interface LibraryModelGateway {
  describe(purpose: LibraryModelRequest["purpose"]): Promise<LibraryModelInfo>;
  generate(request: LibraryModelRequest): Promise<LibraryModelResponse>;
  /** 设置改了以后，停下还在发给已收回授权的模型的请求。换成别的模型时可以重试，由新模型接着做。 */
  revoke(settings: LibrarySettings): void;
}

/** 可以稍后自动重试的错误。 */
export const LIBRARY_TRANSIENT_ISSUES: ReadonlySet<LibraryIssueCode> = new Set([
  "open-failed",
  "model-rate-limited",
  "model-timeout",
  "model-failed",
]);
