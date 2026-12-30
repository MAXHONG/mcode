#!/usr/bin/env node
import { mkdtemp, readFile, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isFields } from "../runtime/peer.js";
import type { ConnectorManifest } from "../contract.js";
import { checkUndeclared } from "./declared.js";
import { checkDocuments } from "./documentSteps.js";
import { HostSide, withProblems } from "./hostSide.js";
import { t, textOf } from "./language.js";
import { type PluginUnderTest, readPlugin } from "./manifest.js";
import { checkMessages } from "./messageSteps.js";
import { ConnectorProgram, type LaunchOptions } from "./program.js";
import { Redactor } from "./redactor.js";
import { CheckFailure, Report, requireNoIssues } from "./report.js";
import { findIssues } from "./shape.js";
import { signInShape } from "./wireShapes.js";

const APP_VERSION = "0.0.0-check";
/** 扫码和浏览器登录要等人操作。 */
const SIGN_IN_MS = 10 * 60_000;

const USAGE = t(
  `用法：node check.mjs <插件目录> [选项]

  --account <文件>     登录表单的内容，JSON：{"server": "...", "password": "..."}
  --set <键=值>        补充或覆盖一个字段，可以写多次；密码请写在文件里
  --yes                登录中要用户同意的事都同意
  --connector <id>     插件里有几个连接器时选一个
  --source <名称或 id> 列哪个来源，默认第一个
  --link <网址>        试一个用户会粘贴的链接，并列出它
  --open <数量>        最多打开几篇，默认 5
  --revoke             最后试一次撤销授权`,
  `Usage: node check.mjs <plugin directory> [options]

  --account <file>        sign-in form values as JSON: {"server": "...", "password": "..."}
  --set <key=value>       add or replace one value; repeatable; keep passwords in the file
  --yes                   agree to everything the sign-in asks consent for
  --connector <id>        which connector to run when the plugin has several
  --source <name or id>   which source to list; the first by default
  --link <url>            try a link that a user would paste, and list it
  --open <count>          how many documents to open; 5 by default
  --revoke                try revoking the authorization at the end`,
);

async function main(): Promise<number> {
  const { values, positionals } = readArguments();
  const [directory] = positionals;
  if (!directory || positionals.length > 1) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const form = await readForm(values.account, values.set);
  const redactor = new Redactor();
  const report = new Report(redactor);
  const plugin = await report.step("plugin.json", async (notes) => {
    const found = await readPlugin(directory);
    notes.result(`${found.name} ${found.version}`);
    return found;
  });
  if (!plugin) return 1;
  const connector = pickConnector(plugin, values.connector);
  report.line(
    `${textOf(connector.descriptor.title)}  ${t("会连接", "connects to")} ${connector.hosts.join(", ")}`,
  );

  // 真实路径：权限按真实路径放行，macOS 的临时目录本身是符号链接。
  const workspace = await realpath(await mkdtemp(join(tmpdir(), "mcode-connector-check-")));
  const host = new HostSide(
    { values: form, acceptConfirm: values.yes, loginHosts: connector.descriptor.loginHosts },
    redactor,
    report,
  );
  const run = new CheckRun(plugin, connector, host, redactor, report, workspace);
  try {
    if (await run.signIn())
      await run.useAccount(async (program, accountDirectory) => {
        const { documents, messages } = connector.descriptor.capabilities;
        if (documents)
          await checkDocuments(program, report, {
            source: values.source,
            link: values.link,
            open: values.open,
            directory: accountDirectory,
            search: documents.search === true,
          });
        else
          await checkUndeclared(
            program,
            report,
            "documents/listSources",
            { cursor: null },
            "capabilities.documents",
          );
        if (messages) await checkMessages(program, report, messages);
        else
          await checkUndeclared(
            program,
            report,
            "messages/listConversations",
            { cursor: null },
            "capabilities.messages",
          );
        if (values.revoke)
          await report.step("revoke", async (notes) => {
            const { revoked } = await program.call("revoke", {});
            notes.result(
              revoked
                ? t("平台已撤销", "revoked on the platform")
                : t(
                    "平台不支持，界面会告诉用户去哪里撤销",
                    "not supported; the user is told where",
                  ),
            );
          });
      });
    await run.checkOrphan();
  } finally {
    run.killAll();
    await rm(workspace, { recursive: true, force: true });
  }
  report.line("");
  report.line(
    t(
      `通过 ${report.passed} 步，失败 ${report.failed} 步，提醒 ${report.warnings} 条；一共发出约 ${host.calls} 次平台请求。`,
      `${report.passed} passed, ${report.failed} failed, ${report.warnings} warnings; about ${host.calls} platform requests.`,
    ),
  );
  return report.failed > 0 ? 1 : 0;
}

/** 一次检查里先后启动的几个进程：登录用的、账号用的，以及试标准输入关闭的。 */
class CheckRun {
  private readonly programs: ConnectorProgram[] = [];
  /** 至少成功启动过一次。 */
  private runnable = false;

  constructor(
    private readonly plugin: PluginUnderTest,
    private readonly connector: ConnectorManifest,
    private readonly host: HostSide,
    private readonly redactor: Redactor,
    private readonly report: Report,
    private readonly workspace: string,
  ) {}

  async signIn(): Promise<boolean> {
    const { host, report, redactor } = this;
    const directory = await mkdtemp(join(this.workspace, "sign-in-"));
    const program = await this.start("sign-in", directory);
    if (!program) return false;
    const grants = this.connector.descriptor.grants.map(({ id }) => id);
    const done = await report.step("signIn", async (notes) => {
      const result = await host
        .duringSignIn(() => program.call("signIn", { grants, current: null }, SIGN_IN_MS))
        .catch((error: unknown) => {
          throw withProblems(host, error);
        });
      redactor.add(result.secrets);
      requireNoIssues(findIssues(signInShape, result, "signIn"));
      host.secrets = structuredClone(result.secrets);
      const granted = result.grants.filter(({ state }) => state === "granted").length;
      notes.result(
        t(`得到 ${granted}/${grants.length} 项授权`, `${granted}/${grants.length} grants`),
      );
      if (result.identity.key === null)
        notes.warn(
          t(
            "没有 identity.key：换了人登录时认不出来",
            "no identity.key, so signing in as someone else cannot be detected",
          ),
        );
      const required = this.connector.descriptor.grants.filter((grant) => grant.required);
      const states = new Map(result.grants.map(({ id, state }) => [id, state]));
      for (const { id } of required.filter((grant) => states.get(grant.id) !== "granted"))
        notes.warn(t(`必须的授权 ${id} 没有拿到`, `the required grant ${id} is missing`));
      return true;
    });
    await this.finish(program);
    if (!done) return false;
    // Mcode 登录成功后会把目录改名，里面不能记绝对路径。
    await rename(directory, this.accountDirectory);
    return true;
  }

  async useAccount(
    run: (program: ConnectorProgram, directory: string) => Promise<void>,
  ): Promise<void> {
    const program = await this.start("account", this.accountDirectory);
    if (!program) return;
    await run(program, this.accountDirectory);
    await this.finish(program);
  }

  /** Mcode 异常退出时只会关闭标准输入，连接器要自己退出。 */
  async checkOrphan(): Promise<void> {
    if (!this.runnable) return;
    const directory = await mkdtemp(join(this.workspace, "orphan-"));
    const options = this.launch("account", directory);
    const program = this.spawn(options);
    await this.report.step(t("关闭标准输入", "close stdin"), async (notes) => {
      await program.initialize(options, APP_VERSION);
      await program.stop("stdin");
      notes.result(t("自己退出了", "it exited by itself"));
    });
  }

  killAll(): void {
    for (const program of this.programs) program.kill();
  }

  private get accountDirectory(): string {
    return join(this.workspace, "account");
  }

  private launch(mode: LaunchOptions["mode"], directory: string): LaunchOptions {
    return {
      root: this.plugin.root,
      main: this.connector.main,
      connectorId: `${this.plugin.name}@local/${this.connector.id}`,
      mode,
      directory,
    };
  }

  private spawn(options: LaunchOptions): ConnectorProgram {
    const program = new ConnectorProgram(options, this.host, this.redactor, this.report);
    this.programs.push(program);
    return program;
  }

  private async start(
    mode: LaunchOptions["mode"],
    directory: string,
  ): Promise<ConnectorProgram | null> {
    const options = this.launch(mode, directory);
    const program = this.spawn(options);
    const ready = await this.report.step(`initialize (${mode})`, async () => {
      await program.initialize(options, APP_VERSION);
      this.runnable = true;
      return true;
    });
    return ready ? program : null;
  }

  /** 退出，并说出过程中不合格、但当时没有让某一步失败的地方。 */
  private async finish(program: ConnectorProgram): Promise<void> {
    await this.report.step("shutdown", () => program.stop("shutdown"));
    const problems = [
      ...program.invalidOutput.map((reason) =>
        t(
          `标准输出里有不是协议的内容（${reason}）。调试输出请写到标准错误`,
          `stdout has something that is not the protocol (${reason}). Write debug output to stderr`,
        ),
      ),
      ...[...program.leaks].map((place) =>
        t(`密码或令牌出现在${place}里`, `a password or token appears in ${place}`),
      ),
      ...this.host.problems.splice(0),
    ];
    if (problems.length > 0)
      await this.report.step(t("输出内容", "output"), async () => {
        throw new CheckFailure([...new Set(problems)]);
      });
  }
}

function readArguments() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        account: { type: "string" },
        set: { type: "string", multiple: true, default: [] },
        yes: { type: "boolean", default: false },
        connector: { type: "string" },
        source: { type: "string" },
        link: { type: "string" },
        open: { type: "string", default: "5" },
        revoke: { type: "boolean", default: false },
      },
    });
    const open = Number(values.open);
    if (!Number.isSafeInteger(open) || open < 0) throw new Error("--open");
    return { values: { ...values, open }, positionals };
  } catch (error) {
    throw new CheckFailure([(error as Error).message, USAGE]);
  }
}

async function readForm(
  path: string | undefined,
  extra: readonly string[],
): Promise<Record<string, string>> {
  const form: Record<string, string> = {};
  if (path) {
    const source = await readFile(path, "utf8").catch(() => {
      throw new CheckFailure([t(`读不了 ${path}`, `cannot read ${path}`)]);
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      // 解析错误里会带文件内容，可能是密码，不显示。
      throw new CheckFailure([t(`${path} 不是有效的 JSON`, `${path} is not valid JSON`)]);
    }
    if (!isFields(parsed) || Object.values(parsed).some((value) => typeof value !== "string"))
      throw new CheckFailure([
        t(`${path} 要写成 {"字段": "内容"}`, `${path} must look like {"field": "value"}`),
      ]);
    Object.assign(form, parsed);
  }
  for (const pair of extra) {
    const at = pair.indexOf("=");
    if (at < 1) throw new CheckFailure([t("--set 要写成 键=值", "--set needs key=value")]);
    form[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return form;
}

function pickConnector(plugin: PluginUnderTest, id: string | undefined): ConnectorManifest {
  const ids = plugin.connectors.map((connector) => connector.id).join(", ");
  if (id === undefined && plugin.connectors.length > 1)
    throw new CheckFailure([
      t(`用 --connector 选一个：${ids}`, `choose one with --connector: ${ids}`),
    ]);
  const connector = plugin.connectors.find((item) => id === undefined || item.id === id);
  if (!connector)
    throw new CheckFailure([t(`没有 ${id}，只有 ${ids}`, `no ${id}; there is ${ids}`)]);
  return connector;
}

try {
  process.exitCode = await main();
} catch (error) {
  const lines = error instanceof CheckFailure ? error.problems : [String((error as Error).stack)];
  process.stderr.write(`${lines.join("\n")}\n`);
  process.exitCode = 2;
}
