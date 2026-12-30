import type { LibraryIssue, LibraryIssueCode } from "@mcode/shared";
import { LIBRARY_SOURCE_BLOCKED_ISSUES } from "./remote.js";

/** 连着有这么多篇都没读出来，多半是平台有问题，先停一会儿再试。 */
const FAILED_DOCUMENTS = 3;
/**
 * 同一篇连着这么多次没有读成，多半是它自己的问题：附件太大、每次都下载超时，或者要翻的页太多、
 * 每次都被限流。没有登录和额度用完不会是某一篇造成的。
 */
const STOPS_IN_ROW = 3;
const MAY_BE_ONE_DOCUMENT: ReadonlySet<LibraryIssueCode> = new Set([
  "source-offline",
  "source-rate-limited",
  "interrupted",
]);

interface Verdict {
  /** 记为这一篇失败一次；为 null 时放回队列，不计次数。 */
  failure: LibraryIssue | null;
  /** 整个账号先停下来的原因；为 null 时接着整理后面的。 */
  blocks: LibraryIssueCode | null;
}

/**
 * 后台整理打开在线文档失败时，分清是这一篇的问题还是整个账号的问题。只看一次分不清，判断错了，
 * 要么一篇坏文档让后面的永远轮不到，要么平台出一次故障就让很多篇用完重试次数。
 */
export class OpenTrouble {
  private readonly failed = new Set<string>();
  private stopped: { documentId: string; times: number } | null = null;

  /** 有一篇读成了。 */
  clear(): void {
    this.failed.clear();
    this.stopped = null;
  }

  judge(documentId: string, issue: LibraryIssue): Verdict {
    if (issue.code === "open-failed") {
      this.stopped = null;
      this.failed.add(documentId);
      const everywhere = this.failed.size >= FAILED_DOCUMENTS;
      return { failure: issue, blocks: everywhere ? "source-offline" : null };
    }
    if (MAY_BE_ONE_DOCUMENT.has(issue.code)) {
      const times = this.stopped?.documentId === documentId ? this.stopped.times + 1 : 1;
      this.stopped = { documentId, times };
      // 打开到一半连接器换了版本，或者账号重新登录：账号没有问题，马上再读一次。
      if (times < STOPS_IN_ROW)
        return { failure: null, blocks: issue.code === "interrupted" ? null : issue.code };
      this.stopped = null;
      return { failure: { code: "open-failed" }, blocks: null };
    }
    if (LIBRARY_SOURCE_BLOCKED_ISSUES.has(issue.code)) return { failure: null, blocks: issue.code };
    // 没有权限、已删除、读不懂：平台有回应，与它是否正常无关。
    this.clear();
    return { failure: issue, blocks: null };
  }
}
