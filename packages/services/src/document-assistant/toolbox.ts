import { ChangePlanner } from "./changePlanner.js";
import { CommentPlanner } from "./commentPlanner.js";
import { DocumentAccess } from "./documentAccess.js";
import { DocumentReading } from "./documentReading.js";
import { listDocuments } from "./documentStore.js";
import { listChanges } from "./ledgerStore.js";
import { LibrarySources } from "./librarySources.js";
import { ReadingGrantNeeded } from "./readingGrant.js";
import { numberText, ReadingTools } from "./readingTools.js";
import type { TaskSession } from "./taskSession.js";
import { ToolInputError } from "./toolInput.js";
import { parseToolInput, type ToolInput, type ToolName } from "./toolSchemas.js";

/** 模型调用的工具在这里落到实处。不管哪个阶段，这里只读和列改动，没有一处会写平台。 */
export class Toolbox {
  readonly access: DocumentAccess;
  readonly planner: ChangePlanner;
  readonly comments: CommentPlanner;
  readonly reader: ReadingTools;
  readonly reading: DocumentReading;
  readonly library: LibrarySources;

  constructor(
    session: TaskSession,
    options: {
      /** 执行时只能读这几篇；出计划时为 null。 */
      allowed: ReadonlySet<number> | null;
      already: { places: number; documents: ReadonlySet<number> };
    },
  ) {
    this.access = new DocumentAccess(session);
    this.reading = new DocumentReading(session);
    this.planner = new ChangePlanner(session, this.access, this.reading, options.already);
    this.comments = new CommentPlanner(session, this.reading, this.planner);
    this.library = new LibrarySources(session);
    this.reader = new ReadingTools(
      session,
      this.access,
      this.reading,
      this.library,
      options.allowed,
    );
  }

  run(name: ToolName, value: unknown, maxChars: number): Promise<string> {
    const { reader, planner, comments } = this;
    switch (name) {
      case "read_document":
        return reader.readDocument(inputOf(name, value), maxChars);
      case "find_rows":
        return reader.findRows(inputOf(name, value), maxChars);
      case "read_comments":
        return reader.readComments(inputOf(name, value), planner, maxChars);
      case "search_library":
        return reader.searchLibrary(inputOf(name, value), maxChars);
      case "show_guide":
        return Promise.resolve(reader.showGuide(inputOf(name, value)));
      case "plan_rows":
      case "change_rows":
        return planner.rows(inputOf(name, value));
      case "plan_text":
      case "change_text":
        return planner.text(inputOf(name, value));
      case "plan_table":
      case "change_table":
        return planner.table(inputOf(name, value));
      case "plan_comments":
        return comments.plan(inputOf(name, value), true);
      case "answer_comments":
        return comments.plan(inputOf(name, value), false);
      case "read_whole":
      case "ask_user":
      case "suggest_undo":
      case "submit_plan":
      case "skip_changes":
      case "write_rows":
      case "write_text":
        throw new ToolInputError("现在不能用这个工具。");
    }
  }
}

/** 开始以后用的：只能读这次任务里打开过的几篇；已经列进清单的处数算在上限里。 */
export async function runToolbox(session: TaskSession): Promise<Toolbox> {
  const { taskId } = session;
  return session.read((db) => {
    const changes = listChanges(db, taskId);
    return new Toolbox(session, {
      allowed: new Set(listDocuments(db, taskId).map(({ number }) => number)),
      already: {
        places: changes.length,
        documents: new Set(changes.map(({ document }) => document)),
      },
    });
  });
}

/**
 * 开始以后查资料，遇到还没有授权的一篇，不停下来请用户授权，只告诉模型没有读。problem 的参数是哪一篇。给了 only
 * 时，只有这几个编号这样处理，别的照旧停下。
 */
export async function runGranted(
  run: () => Promise<string>,
  problem: (what: string) => string,
  only: ReadonlySet<number> | null = null,
): Promise<string> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ReadingGrantNeeded)) throw error;
    if (only && !only.has(error.document.number)) throw error;
    throw new ToolInputError(problem(numberText(error.document)));
  }
}

export function inputOf<Name extends ToolName>(name: Name, value: unknown): ToolInput<Name> {
  const parsed = parseToolInput(name, value);
  if (!parsed.ok) throw new ToolInputError(parsed.problem);
  return parsed.input;
}
