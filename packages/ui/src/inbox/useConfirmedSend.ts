import { useCallback, useEffect, useRef, useState } from "react";
import type { InboxIssue, InboxIssueCode } from "@mcode/shared";
import { knownInboxIssue, reportInboxFailure } from "./inboxErrors.js";
import { createRequestId } from "./requestId.js";
import { useReadingPause } from "./useReadingPause.js";

const CHECK_MS = 2_500;
const SLOW_MS = 10_000;

/** 服务在发送之前就拒绝了，可以确定没有发出去。 */
const REFUSED: ReadonlySet<InboxIssueCode> = new Set([
  "draft-changed",
  "new-messages",
  "draft-has-blanks",
  "text-empty",
  "text-too-long",
  "send-unavailable",
  "account-paused",
  "busy",
  "not-allowed-here",
  "not-found",
  "conflict",
  "invalid-request",
]);

/** 用户看到的内容已经不是最新的。 */
const OUTDATED: ReadonlySet<InboxIssueCode> = new Set(["draft-changed", "new-messages"]);

export interface SendOutcome {
  status: "sending" | "sent" | "unknown" | "failed";
  issue: InboxIssue | null;
}

export type SendNotice =
  /** 内容和刚才看到的不一样了，要再看一遍。 */
  | { kind: "changed" }
  /** 点了之后断线，重新连上后服务里没有这次发送的记录。 */
  | { kind: "not-sent" }
  | { kind: "failed"; issue: InboxIssue };

export interface SendRequest<Content> {
  /** 和 content 一起生成：同一个编号服务只发一次，内容变了就换一个。 */
  requestId: string;
  content: Content;
  phase: "ready" | "sending" | "checking";
  notice: SendNotice | null;
  /** 等得有点久，提示可以先关掉。 */
  slow: boolean;
}

export interface ConfirmedSend<Content> {
  request: SendRequest<Content> | null;
  /** 内容刚显示或刚换过，还不接受确认。 */
  paused: boolean;
  open(content: Content): void;
  /** 确认框开着时内容变了：换上新的，等用户再确认。发送中不换。 */
  replace(content: Content): void;
  confirm(): void;
  close(): void;
}

/**
 * 发送确认框的状态。真正发送只有用户点击后的一次 submit；
 * 之后结果不明时只用 lookup 重读服务里的记录，绝不再调用 submit。
 */
export function useConfirmedSend<Content>(options: {
  submit(requestId: string, content: Content): Promise<SendOutcome>;
  /** 服务里这次发送的状态；没有记录时返回 null。 */
  lookup(requestId: string, content: Content): Promise<SendOutcome | null>;
  /** 服务说内容变了：重新读取，返回最新的内容给用户再看一遍；已经不能发时返回 null。 */
  reload(content: Content): Promise<Content | null>;
  /** 有了结果：已经发出，或不知道有没有发出。确认框随之关闭。 */
  onSettled(status: "sent" | "unknown", content: Content): void;
}): ConfirmedSend<Content> {
  const [request, setRequest] = useState<SendRequest<Content> | null>(null);
  const latest = useRef(options);
  latest.current = options;
  /** 已经点过发送的编号。连点两次、React 重渲染之前的第二次点击都挡在这里。 */
  const submitted = useRef<string | null>(null);
  const paused = useReadingPause(request?.requestId ?? null);

  /** 只改仍然开着的这一次。关掉确认框后，结果由事项自己的状态显示。 */
  const update = useCallback((requestId: string, patch: Partial<SendRequest<Content>>) => {
    setRequest((current) =>
      current?.requestId === requestId ? { ...current, ...patch } : current,
    );
  }, []);

  const again = useCallback(
    (requestId: string, content: Content, notice: SendNotice) => {
      submitted.current = null;
      const next = { requestId: createRequestId(), content, notice };
      update(requestId, { ...next, phase: "ready", slow: false });
    },
    [update],
  );

  /** 确定没有发出去。 */
  const refused = useCallback(
    async (requestId: string, content: Content, issue: InboxIssue) => {
      if (!OUTDATED.has(issue.code)) return again(requestId, content, { kind: "failed", issue });
      try {
        const next = await latest.current.reload(content);
        if (next) again(requestId, next, { kind: "changed" });
        else setRequest((current) => (current?.requestId === requestId ? null : current));
      } catch (error) {
        const failure = reportInboxFailure("send-reload", error);
        again(requestId, content, { kind: "failed", issue: failure });
      }
    },
    [again],
  );

  const settle = useCallback(
    (requestId: string, content: Content, outcome: SendOutcome): boolean => {
      switch (outcome.status) {
        case "sending":
          return false;
        case "failed":
          void refused(requestId, content, outcome.issue ?? { code: "internal" });
          return true;
        case "sent":
        case "unknown":
          setRequest((current) => (current?.requestId === requestId ? null : current));
          latest.current.onSettled(outcome.status, content);
          return true;
      }
    },
    [refused],
  );

  const confirm = useCallback(() => {
    if (!request || request.phase !== "ready" || paused) return;
    if (submitted.current === request.requestId) return;
    const { requestId, content } = request;
    submitted.current = requestId;
    update(requestId, { phase: "sending", notice: null });
    void (async () => {
      try {
        const outcome = await latest.current.submit(requestId, content);
        if (!settle(requestId, content, outcome)) update(requestId, { phase: "checking" });
      } catch (error) {
        const issue = reportInboxFailure("send", error);
        if (!REFUSED.has(knownInboxIssue(error)?.code ?? "internal")) {
          update(requestId, { phase: "checking" });
          return;
        }
        await refused(requestId, content, issue);
      }
    })();
  }, [paused, refused, request, settle, update]);

  const waitingId = request && request.phase !== "ready" ? request.requestId : null;
  useEffect(() => {
    if (!waitingId) return;
    const timer = setTimeout(() => update(waitingId, { slow: true }), SLOW_MS);
    return () => clearTimeout(timer);
  }, [update, waitingId]);

  const checking = request?.phase === "checking" ? request : null;
  const checkingId = checking?.requestId ?? null;
  const checkingContent = useRef(checking?.content);
  checkingContent.current = checking?.content;
  useEffect(() => {
    if (!checkingId) return;
    let stopped = false;
    let missing = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const content = checkingContent.current as Content;
        const outcome = await latest.current.lookup(checkingId, content);
        if (stopped) return;
        if (outcome) {
          missing = 0;
          if (settle(checkingId, content, outcome)) return;
        } else if (++missing >= 2) {
          // 请求可能还在路上，连着两次都没有记录才算没有发。编号不换：万一晚到，也只会发一次。
          submitted.current = null;
          update(checkingId, { phase: "ready", notice: { kind: "not-sent" }, slow: false });
          return;
        }
      } catch (error) {
        // 还没有重新连上，接着等。
        reportInboxFailure("send-check", error);
      }
      if (!stopped) timer = setTimeout(() => void check(), CHECK_MS);
    };
    timer = setTimeout(() => void check(), CHECK_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [checkingId, settle, update]);

  const open = useCallback((content: Content) => {
    setRequest({
      requestId: createRequestId(),
      content,
      phase: "ready",
      notice: null,
      slow: false,
    });
  }, []);
  const replace = useCallback((content: Content) => {
    setRequest((current) =>
      current?.phase === "ready"
        ? { ...current, requestId: createRequestId(), content, notice: { kind: "changed" } }
        : current,
    );
  }, []);
  const close = useCallback(() => setRequest(null), []);

  return { request, paused, open, replace, confirm, close };
}
