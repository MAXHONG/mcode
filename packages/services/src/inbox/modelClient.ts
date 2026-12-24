import {
  InboxError,
  type InboxIssueCode,
  type McodeWorkspaceModelMessage,
  PRIVATE_QUERY_SOURCES,
} from "@mcode/shared";
import type { z } from "zod";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { PrivateModelGateway, PrivateModelInfo } from "#src/private-model/contract.js";
import {
  createPrivateModelGateway,
  type PrivateModelGatewayOptions,
  readModelJson,
  withRetryNote,
} from "#src/private-model/index.js";
import type { InboxDatabase } from "./database.js";
import type { JobKind } from "./jobStore.js";
import { takeRequest } from "./modelRequests.js";
import { readSettings } from "./settingsStore.js";

/** 过一会儿再试可能就好了的问题。 */
export const TRANSIENT_ISSUES: ReadonlySet<InboxIssueCode> = new Set([
  "model-rate-limited",
  "model-timeout",
  "model-failed",
]);

/** 内容超出模型能读的长度。调用方减少内容后重试，不直接给用户看。 */
export class ContentTooLong extends Error {
  override name = "ContentTooLong";
}

export type ModelClientOptions = Pick<
  PrivateModelGatewayOptions<JobKind>,
  "agent" | "models" | "workspaceDir"
>;

interface ModelClientDependencies extends ModelClientOptions {
  database: InboxDatabase;
  logger: ServiceLogger;
}

interface ModelQuestion<T> {
  purpose: JobKind;
  messages: McodeWorkspaceModelMessage[];
  schema: z.ZodType<T>;
  maxOutputTokens: number;
  timeoutMs: number;
  signal: AbortSignal;
}

/** 收件箱唯一的模型出口：没有任何工具，只要 JSON，每一次请求都算进当天的次数。 */
export class ModelClient {
  private readonly gateway: PrivateModelGateway<JobKind>;

  constructor(private readonly deps: ModelClientDependencies) {
    const { database } = deps;
    this.gateway = createPrivateModelGateway<JobKind>({
      agent: deps.agent,
      models: deps.models,
      chosen: () => database.read((db) => readSettings(db).model, null),
      querySources: {
        triage: PRIVATE_QUERY_SOURCES.inboxTriage,
        draft: PRIVATE_QUERY_SOURCES.inboxDraft,
        digest: PRIVATE_QUERY_SOURCES.inboxDigest,
      },
      workspaceDir: deps.workspaceDir,
      failure: (code) => {
        if (code === "too-long") return new ContentTooLong();
        // 不带工具，不会出现；对用户来说都是这个模型用不了。
        if (code === "model-no-tools") return new InboxError("model-unavailable");
        // 收件箱没有单独的说明，和别的模型问题一样隔一会儿再试。
        return new InboxError(code === "model-no-balance" ? "model-failed" : code);
      },
      logger: deps.logger,
    });
  }

  /** 没有指定模型或模型用不了时抛 InboxError。 */
  describe(purpose: JobKind): Promise<PrivateModelInfo> {
    return this.gateway.describe(purpose);
  }

  revoke: PrivateModelGateway<JobKind>["revoke"] = (chosen) => this.gateway.revoke(chosen);

  /** 格式不对时说明问题再试一次，仍不对抛 invalid-output；当天次数用完抛 daily-limit。 */
  async ask<T>(question: ModelQuestion<T>): Promise<T> {
    const { schema, messages: original, ...request } = question;
    let messages = original;
    for (let attempt = 1; ; attempt += 1) {
      question.signal.throwIfAborted();
      const admitted = await this.deps.database.write((db) => takeRequest(db, Date.now()), false);
      if (!admitted) throw new InboxError("daily-limit");
      const reply = await this.gateway.generate({ ...request, messages });
      const parsed =
        reply.finishReason === "length"
          ? { ok: false as const, reason: "写得太长，没有写完就被截断了，请写短一些" }
          : readModelJson(reply.text, schema);
      if (parsed.ok) return parsed.value;
      if (attempt === 2) throw new InboxError("invalid-output");
      messages = withRetryNote(original, parsed.reason);
    }
  }
}

const MAX_SHRINKS = 3;

/** 篇幅是按字数估算的，可能偏小；模型说放不下时减半再试。 */
export async function shrinkToFit<T>(room: number, ask: (room: number) => Promise<T>): Promise<T> {
  for (let shrinks = 0; ; shrinks += 1) {
    try {
      return await ask(Math.floor(room / 2 ** shrinks));
    } catch (error) {
      if (!(error instanceof ContentTooLong)) throw error;
      if (shrinks === MAX_SHRINKS) throw new InboxError("model-failed");
    }
  }
}
