import { ConnectorError } from "../connectorError.js";
import { t } from "./language.js";
import type { Redactor } from "./redactor.js";
import { isKnownErrorCode } from "./wireShapes.js";

const COLORS = { green: 32, red: 31, yellow: 33, dim: 2 } as const;
const useColor = process.stdout.isTTY === true && !process.env.NO_COLOR;
const paint = (color: keyof typeof COLORS, value: string) =>
  useColor ? `\u001B[${COLORS[color]}m${value}\u001B[0m` : value;

const MAX_PROBLEMS = 20;

/** 汉字在终端里占两格，按格数对齐。 */
function pad(name: string): string {
  const wide = name.match(/\p{Script=Han}/gu)?.length ?? 0;
  return name.padEnd(26 - wide);
}

/** 说清楚哪里不对，不带堆栈。 */
export class CheckFailure extends Error {
  constructor(readonly problems: string[]) {
    super(problems[0]);
    this.name = "CheckFailure";
  }
}

export function requireNoIssues(issues: string[]): void {
  if (issues.length > 0) throw new CheckFailure(issues);
}

export interface StepNotes {
  /** 显示在步骤名后面的一句结果。 */
  result(value: string): void;
  note(value: string): void;
  /** 不影响结果，但上架前应该看一眼。 */
  warn(value: string): void;
}

/** 逐步打印结果和耗时。内容里只放名称、数量和错误码，不放正文；密码和令牌一律遮住。 */
export class Report {
  passed = 0;
  failed = 0;
  warnings = 0;

  constructor(private readonly redactor: Redactor) {}

  line(value: string): void {
    process.stdout.write(`${this.redactor.clean(value)}\n`);
  }

  /** 连接器写到标准错误的内容。 */
  output(value: string): void {
    this.line(paint("dim", `    | ${value}`));
  }

  /** 失败时返回 undefined，由调用方决定还能不能往下走。 */
  async step<T>(name: string, run: (notes: StepNotes) => Promise<T>): Promise<T | undefined> {
    const startedAt = performance.now();
    const lines: string[] = [];
    let summary = "";
    const notes: StepNotes = {
      result: (value) => (summary = value),
      note: (value) => lines.push(`    ${value}`),
      warn: (value) => {
        this.warnings++;
        lines.push(paint("yellow", `    ! ${value}`));
      },
    };
    const finish = (mark: string) => {
      const elapsed = paint("dim", `${Math.round(performance.now() - startedAt)} ms`);
      this.line([mark, pad(name), summary, elapsed].filter(Boolean).join("  "));
      for (const line of lines) this.line(line);
    };
    try {
      const value = await run(notes);
      this.passed++;
      finish(paint("green", "✓"));
      return value;
    } catch (error) {
      this.failed++;
      finish(paint("red", "✗"));
      for (const problem of describe(error)) this.line(paint("red", `    ${problem}`));
      return undefined;
    }
  }
}

function describe(error: unknown): string[] {
  if (error instanceof CheckFailure) {
    const more = error.problems.length - MAX_PROBLEMS;
    return more > 0
      ? [...error.problems.slice(0, MAX_PROBLEMS), t(`还有 ${more} 处同类问题`, `and ${more} more`)]
      : error.problems;
  }
  if (error instanceof ConnectorError)
    return isKnownErrorCode(error.code)
      ? [failureText(error)]
      : [
          failureText(error),
          t(
            "Mcode 不认识这个错误码，会当成连接器自己出错",
            "Mcode does not know this code and reports it as a fault in the connector",
          ),
        ];
  return [error instanceof Error ? error.message : String(error)];
}

function failureText(error: ConnectorError): string {
  const wait = error.retryAt
    ? t(
        `，${Math.ceil((error.retryAt - Date.now()) / 1_000)} 秒后可以再试`,
        `, retry in ${Math.ceil((error.retryAt - Date.now()) / 1_000)} s`,
      )
    : "";
  const extra = [error.detail, error.traceId].filter(Boolean).join(", ");
  return `${t("连接器返回错误", "the connector returned an error")}: ${error.code}${extra ? ` (${extra})` : ""}${wait}`;
}
