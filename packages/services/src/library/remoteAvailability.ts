import type { LibraryIssueCode } from "@mcode/shared";
import type { RemoteAccountRef, RemoteAccountState } from "./remote.js";

/** 第一次发现连不上之后，这么久内直接失败：回答和核对有总时限，不能每一篇都等到超时。 */
const FAIL_FAST_MS = 30_000;

interface Outage {
  issue: LibraryIssueCode;
  noticedAt: number;
  /** 在这之前不联网，直接失败。 */
  failFastUntil: number;
  /** 在这之前算连不上。 */
  until: number;
}

/**
 * 各账号现在能不能连上。连接器明确说的一直有效，直到它说恢复、到了重试时间，或者又读成功了；
 * 打开文档时自己发现的只管很短一段时间，过后再试。
 */
export class RemoteAvailability {
  private readonly outages = new Map<string, Outage>();
  private readonly reachedAt = new Map<string, number>();

  constructor(private readonly now: () => number) {}

  set(account: RemoteAccountRef, state: RemoteAccountState, retryAt?: number): void {
    const now = this.now();
    if (state === "ready") {
      this.outages.delete(keyOf(account));
      return;
    }
    const until = state === "signed-out" ? Infinity : (retryAt ?? Infinity);
    // 限流时不拦：次数由连接器自己掌握，它知道这一次能不能发。
    const failFastUntil = {
      "signed-out": until,
      disabled: until,
      offline: now + FAIL_FAST_MS,
      limited: now,
    }[state];
    const issue: LibraryIssueCode =
      state === "limited" ? "source-rate-limited" : (`source-${state}` as const);
    this.outages.set(keyOf(account), { issue, noticedAt: now, failFastUntil, until });
  }

  /** 平台有回应；文档本身没权限、已删除也算。 */
  noteReached(account: RemoteAccountRef): void {
    this.outages.delete(keyOf(account));
    this.reachedAt.set(keyOf(account), this.now());
  }

  noteFailure(account: RemoteAccountRef, issue: LibraryIssueCode): void {
    const now = this.now();
    const known = this.outages.get(keyOf(account));
    const failFastUntil = now + FAIL_FAST_MS;
    const until = Math.max(known?.until ?? 0, failFastUntil);
    this.outages.set(keyOf(account), { issue, noticedAt: now, failFastUntil, until });
  }

  wasReachedAfter(account: RemoteAccountRef, time: number): boolean {
    return (this.reachedAt.get(keyOf(account)) ?? -Infinity) > time;
  }

  /** 不用试就知道打不开时，返回原因。 */
  blockedBy(account: RemoteAccountRef): LibraryIssueCode | null {
    const outage = this.outages.get(keyOf(account));
    return outage && this.now() < outage.failFastUntil ? outage.issue : null;
  }

  /** 现在连不上，或者从 since 起遇到过、之后也没有再连上。 */
  isDown(account: RemoteAccountRef, since: number): boolean {
    const outage = this.outages.get(keyOf(account));
    return outage !== undefined && (this.now() < outage.until || outage.noticedAt >= since);
  }
}

const keyOf = ({ connector, accountId }: RemoteAccountRef) => `${connector}\n${accountId}`;
