import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  LibraryError,
  type LibraryCitation,
  type LibraryConversation,
  type LibraryConversationSummary,
  type LibraryCoverage,
  type LibraryIssue,
  type LibraryIssueCode,
  type LibraryModelRef,
  type LibraryTurn,
  type LibraryTurnStage,
} from "@mcode/shared";
import { oneLine } from "./resultText.js";

const TITLE_CHARS = 40;

const count = z.int().min(0);
/** 4.4.0 只认识 sourceState 的前三种，遇到别的会把整轮的出处都丢掉，所以多出来的另存一项。 */
const citationsSchema: z.ZodType<LibraryCitation[]> = z.array(
  z
    .object({
      index: z.int().min(1),
      documentId: z.string(),
      title: z.string(),
      section: z.string().nullable(),
      anchor: z.string().nullable(),
      quote: z.string().nullable(),
      sourceUrl: z.string().nullable(),
      connector: z.string().optional(),
      verified: z.boolean(),
      sourceState: z.enum(["current", "changed", "missing"]),
      remoteState: z.enum(["no-access", "detached"]).optional(),
      sourceModifiedAt: z.number(),
    })
    .transform(({ remoteState, ...citation }) => ({
      ...citation,
      sourceState: remoteState ?? citation.sourceState,
    })),
);

/** 旧版本读到的是意思最接近的一种。 */
function toStoredCitation(citation: LibraryCitation) {
  const { sourceState } = citation;
  if (sourceState === "no-access")
    return { ...citation, sourceState: "missing", remoteState: sourceState };
  if (sourceState === "detached")
    return { ...citation, sourceState: "changed", remoteState: sourceState };
  return citation;
}

/** 从 listed 往后是有了在线文档以后加的，更早的记录里没有。 */
const coverageSchema: z.ZodType<LibraryCoverage> = z.object({
  documents: count,
  notReady: count,
  missing: count,
  changed: count,
  listed: count.default(0),
  noAccess: count.default(0),
  unauthorized: z
    .array(
      z.object({
        connector: z.string(),
        accountId: z.string(),
        grant: z.string().nullable(),
        documents: count,
      }),
    )
    .optional(),
  offlineConnectors: z.array(z.string()).default([]),
  incompleteTables: count.optional(),
});
const issueSchema: z.ZodType<LibraryIssue> = z.object({
  code: z.string().transform((code) => code as LibraryIssueCode),
  detail: z.string().optional(),
});
const modelSchema: z.ZodType<LibraryModelRef> = z.object({
  providerId: z.string(),
  modelId: z.string(),
});
const statusSchema = z.enum(["running", "done", "failed", "cancelled"]);
const stageSchema = z.enum(["searching", "reading", "answering"]);

interface ConversationRow {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  turn_count: number;
  running: number;
}

interface TurnRow {
  id: string;
  conversation_id: string;
  question: string;
  status: string;
  stage: string | null;
  answer: string;
  citations: string;
  coverage: string | null;
  issue: string | null;
  model: string | null;
  created_at: number;
  finished_at: number | null;
}

type TurnResult =
  | {
      status: "done";
      answer: string;
      citations: LibraryCitation[];
      coverage: LibraryCoverage;
      issue: LibraryIssue | null;
      model: LibraryModelRef;
    }
  | { status: "failed"; issue: LibraryIssue }
  | { status: "cancelled" };

interface RunningTurn {
  id: string;
  conversationId: string;
  owner: string;
  heartbeatAt: number;
}

const SELECT_CONVERSATIONS = `
  SELECT c.id, c.title, c.created_at, c.updated_at,
    (SELECT COUNT(*) FROM turns t WHERE t.conversation_id = c.id) AS turn_count,
    EXISTS (SELECT 1 FROM turns t WHERE t.conversation_id = c.id AND t.status = 'running') AS running
  FROM conversations c`;

/**
 * 问答记录的读写。结束一轮的写入都以“仍在进行”为条件：
 * 取消、删除、超时和回答完成可能同时发生，只有第一个生效。
 */
export class AnswerStore {
  constructor(
    private readonly db: DatabaseSync,
    /** 当前进程的标识，写进正在回答的轮次。 */
    private readonly owner: string,
    private readonly now: () => number,
  ) {}

  createTurn(input: { conversationId: string | null; question: string; model: LibraryModelRef }): {
    conversationId: string;
    turnId: string;
  } {
    const now = this.now();
    const turnId = randomUUID();
    const conversationId = input.conversationId ?? randomUUID();
    this.transaction(() => {
      if (input.conversationId === null) {
        this.db
          .prepare(
            "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
          )
          .run(conversationId, titleFrom(input.question), now, now);
      } else {
        const updated = this.db
          .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
          .run(now, conversationId);
        if (updated.changes === 0) throw new LibraryError("not-found");
        const running = this.db
          .prepare("SELECT 1 FROM turns WHERE conversation_id = ? AND status = 'running'")
          .get(conversationId);
        if (running) throw new LibraryError("busy");
      }
      this.db
        .prepare(
          `INSERT INTO turns (id, conversation_id, question, status, stage, model, owner, heartbeat_at, created_at)
           VALUES (?, ?, ?, 'running', 'searching', ?, ?, ?, ?)`,
        )
        .run(
          turnId,
          conversationId,
          input.question,
          JSON.stringify(input.model),
          this.owner,
          now,
          now,
        );
    });
    return { conversationId, turnId };
  }

  listConversations(): LibraryConversationSummary[] {
    const rows = this.db
      .prepare(`${SELECT_CONVERSATIONS} ORDER BY c.updated_at DESC, c.rowid DESC`)
      .all() as unknown as ConversationRow[];
    return rows.map(toSummary);
  }

  getConversation(id: string): LibraryConversation | null {
    const row = this.db.prepare(`${SELECT_CONVERSATIONS} WHERE c.id = ?`).get(id) as
      | ConversationRow
      | undefined;
    if (!row) return null;
    // 按写入顺序排列；系统时间可能被调回，不能按创建时间。
    const turns = this.db
      .prepare("SELECT * FROM turns WHERE conversation_id = ? ORDER BY rowid")
      .all(id) as unknown as TurnRow[];
    return { ...toSummary(row), turns: turns.map(toTurn) };
  }

  /** 返回 false 表示这一轮已经不归当前进程：被取消、删除，或被别的进程判为中断。 */
  heartbeat(turnId: string): boolean {
    const result = this.db
      .prepare(
        "UPDATE turns SET heartbeat_at = ? WHERE id = ? AND owner = ? AND status = 'running'",
      )
      .run(this.now(), turnId, this.owner);
    return result.changes === 1;
  }

  /** 返回阶段是否真的变了。 */
  setStage(turnId: string, stage: LibraryTurnStage): boolean {
    const result = this.db
      .prepare("UPDATE turns SET stage = ? WHERE id = ? AND status = 'running' AND stage <> ?")
      .run(stage, turnId, stage);
    return result.changes === 1;
  }

  /** 结束一轮，返回所属对话；已经结束或删除时返回 null，不改动任何内容。 */
  finishTurn(turnId: string, result: TurnResult): string | null {
    const now = this.now();
    return this.transaction(() => {
      const row = this.db
        .prepare(
          `UPDATE turns SET status = @status, stage = NULL, finished_at = @now,
             answer = @answer, citations = @citations, coverage = @coverage, issue = @issue,
             model = COALESCE(@model, model)
           WHERE id = @id AND status = 'running' RETURNING conversation_id`,
        )
        .get({
          id: turnId,
          now,
          status: result.status,
          answer: result.status === "done" ? result.answer : "",
          citations: JSON.stringify(
            result.status === "done" ? result.citations.map(toStoredCitation) : [],
          ),
          coverage: result.status === "done" ? JSON.stringify(result.coverage) : null,
          issue: "issue" in result && result.issue ? JSON.stringify(result.issue) : null,
          model: result.status === "done" ? JSON.stringify(result.model) : null,
        }) as { conversation_id: string } | undefined;
      if (!row) return null;
      this.db
        .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
        .run(now, row.conversation_id);
      return row.conversation_id;
    });
  }

  removeConversation(id: string): boolean {
    return this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id).changes === 1;
  }

  listRunning(): RunningTurn[] {
    const rows = this.db
      .prepare(
        "SELECT id, conversation_id, owner, heartbeat_at FROM turns WHERE status = 'running'",
      )
      .all() as unknown as Array<{
      id: string;
      conversation_id: string;
      owner: string;
      heartbeat_at: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      owner: row.owner,
      heartbeatAt: row.heartbeat_at,
    }));
  }

  private transaction<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

function titleFrom(question: string): string {
  return [...oneLine(question)].slice(0, TITLE_CHARS).join("");
}

function toSummary(row: ConversationRow): LibraryConversationSummary {
  return {
    id: row.id,
    title: row.title,
    turnCount: row.turn_count,
    running: row.running === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTurn(row: TurnRow): LibraryTurn {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    question: row.question,
    status: statusSchema.catch("failed").parse(row.status),
    stage: stageSchema.nullable().catch(null).parse(row.stage),
    answer: row.answer,
    citations: readJson(citationsSchema, row.citations) ?? [],
    coverage: readJson(coverageSchema, row.coverage),
    issue: readJson(issueSchema, row.issue),
    model: readJson(modelSchema, row.model),
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

/** 单个字段损坏时按没有处理，不让整段对话打不开。 */
function readJson<T>(schema: z.ZodType<T>, text: string | null): T | null {
  if (text === null) return null;
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
