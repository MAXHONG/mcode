import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  ConnectorNotifications,
  ConnectorToHost,
  WireSecrets,
} from "@mcode/shared/connector-protocol";
import { ConnectorError } from "../connectorError.js";
import { MethodNotFound } from "../runtime/peer.js";
import { t, textOf } from "./language.js";
import type { HostHandlers } from "./program.js";
import type { Redactor } from "./redactor.js";
import { CheckFailure, type Report } from "./report.js";
import { findIssues, type Shape } from "./shape.js";
import { grantReportShape, promptShapes } from "./wireShapes.js";

const LEASE_MS = 60_000;

export interface HostOptions {
  /** 填表用的内容。 */
  values: Record<string, string>;
  /** 自动同意 prompt/confirm。 */
  acceptConfirm: boolean;
  loginHosts: readonly string[];
}

type Prompt = keyof ConnectorToHost;

/** 假的 Mcode 这一边：回答登录时的提问，保管凭证，收下通知。 */
export class HostSide implements HostHandlers {
  secrets: WireSecrets = {};
  calls = 0;
  /** 对方发来的内容不合格，但当时没有办法让哪一步失败。 */
  readonly problems: string[] = [];
  private signingIn = false;
  private lease: { id: string; expiresAt: number } | null = null;
  private callback: {
    server: Server;
    redirectUri: string;
    state: string;
    code: Promise<string>;
  } | null = null;
  private readonly formsShown = new Set<string>();

  constructor(
    private readonly options: HostOptions,
    private readonly redactor: Redactor,
    private readonly report: Report,
  ) {}

  /** 只有登录期间才接受 prompt/*。 */
  async duringSignIn<T>(run: () => Promise<T>): Promise<T> {
    this.signingIn = true;
    try {
      return await run();
    } finally {
      this.signingIn = false;
      this.callback?.server.close();
      this.callback = null;
    }
  }

  async request(method: string, params: object, signal: AbortSignal): Promise<unknown> {
    if (method.startsWith("prompt/")) {
      if (!this.signingIn) {
        this.problems.push(
          `${method}: ${t("只能在登录期间调用", "can only be called while signing in")}`,
        );
        throw new ConnectorError("invalid-request");
      }
      this.requireShape(method, promptShapes[method], params);
      return this.answerPrompt(method as Prompt, params, signal);
    }
    switch (method as Prompt) {
      case "secrets/read":
        return { secrets: this.secrets };
      case "secrets/begin":
        return this.beginLease(signal);
      case "secrets/commit": {
        const { lease, secrets } = params as { lease: string; secrets: WireSecrets };
        this.endLease(lease);
        this.redactor.add(secrets);
        this.secrets = structuredClone(secrets);
        return {};
      }
      case "secrets/abort":
        this.endLease((params as { lease: string }).lease);
        return {};
      default:
        this.problems.push(`${method}: ${t("Mcode 没有这个方法", "Mcode has no such method")}`);
        throw new MethodNotFound();
    }
  }

  notification(method: string, params: object): void {
    switch (method as keyof ConnectorNotifications) {
      case "usage/count":
        this.calls += Number((params as { calls: unknown }).calls) || 0;
        return;
      case "log":
        this.report.output(`log ${JSON.stringify(params)}`);
        return;
      case "grants/report":
        this.requireShape(method, grantReportShape, params);
        return;
      case "messages/activity":
      case "messages/state":
        return;
      default:
        this.problems.push(`${method}: ${t("Mcode 不认识这个通知", "unknown notification")}`);
    }
  }

  private requireShape(method: string, shape: Shape | undefined, params: object): void {
    if (!shape) {
      this.problems.push(`${method}: ${t("Mcode 没有这个方法", "Mcode has no such method")}`);
      throw new MethodNotFound();
    }
    const issues = findIssues(shape, params, method);
    if (issues.length === 0) return;
    this.problems.push(...issues);
    throw new ConnectorError("invalid-request");
  }

  private async answerPrompt(
    method: Prompt,
    params: object,
    signal: AbortSignal,
  ): Promise<unknown> {
    switch (method) {
      case "prompt/form":
        return { values: this.fillForm(params as Parameters<ConnectorToHost["prompt/form"]>[0]) };
      case "prompt/confirm": {
        const step = params as Parameters<ConnectorToHost["prompt/confirm"]>[0];
        this.show(method, step);
        if (this.options.acceptConfirm) return {};
        this.problems.push(
          t(
            "要用户同意才能继续。加上 --yes 表示同意。",
            "It asks for consent. Add --yes to agree.",
          ),
        );
        throw new ConnectorError("login-denied");
      }
      case "prompt/scan": {
        const step = params as Parameters<ConnectorToHost["prompt/scan"]>[0];
        this.requireOfficial(step.url);
        this.show(method, step);
        this.report.line(`    ${step.url}`);
        if (step.userCode) this.report.line(`    ${step.userCode}`);
        return {};
      }
      case "prompt/prepareCallback": {
        this.callback?.server.close();
        this.callback = await listenForCallback();
        const { redirectUri, state } = this.callback;
        return { redirectUri, state };
      }
      case "prompt/browser": {
        const step = params as Parameters<ConnectorToHost["prompt/browser"]>[0];
        const { callback } = this;
        const given = new Set(this.requireOfficial(step.url).searchParams.values());
        if (!callback || !given.has(callback.state) || !given.has(callback.redirectUri)) {
          this.problems.push(
            `prompt/browser.url: ${t(
              "要带上 prepareCallback 给出的 redirectUri 和 state",
              "must carry the redirectUri and state from prepareCallback",
            )}`,
          );
          throw new ConnectorError("login-failed");
        }
        this.show(method, step);
        this.report.line(
          `    ${t("在这台电脑的浏览器里打开", "Open in a browser on this computer")}:`,
        );
        this.report.line(`    ${step.url}`);
        const aborted = new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
        return { code: await Promise.race([callback.code, aborted]) };
      }
      default:
        return {};
    }
  }

  private show(method: string, step: { title: Text; description: Text }): void {
    this.report.line(`    ${method}: ${textOf(step.title)}`);
    const description = textOf(step.description);
    if (description) this.report.line(`      ${description.replaceAll("\n", "\n      ")}`);
  }

  private fillForm(step: Parameters<ConnectorToHost["prompt/form"]>[0]): Record<string, string> {
    this.show("prompt/form", step);
    if (step.problem)
      this.report.line(`      ${textOf(step.problem).replaceAll("\n", "\n      ")}`);
    const signature = step.fields.map(({ key }) => key).join(" ");
    // 又问同一张表，说明填的内容没通过。同样的密码不试第二次，免得账号被锁。
    if (this.formsShown.has(signature)) {
      this.problems.push(
        t(
          "同一张表又问了一次，填的内容没有通过。",
          "The same form was asked again: the values were not accepted.",
        ),
      );
      throw new ConnectorError("login-denied");
    }
    this.formsShown.add(signature);
    const values: Record<string, string> = {};
    const missing: string[] = [];
    for (const { key, secret, required } of step.fields) {
      const value = (this.options.values[key] ?? "").trim();
      if (secret) this.redactor.add(value);
      if (required && !value) missing.push(key);
      values[key] = value;
    }
    if (missing.length > 0) {
      this.problems.push(
        t(
          `登录要填 ${missing.join("、")}。写进 JSON 文件并用 --account 传入。`,
          `Sign-in needs ${missing.join(", ")}. Put them in a JSON file and pass it with --account.`,
        ),
      );
      throw new ConnectorError("login-denied");
    }
    return values;
  }

  /** Mcode 只打开 loginHosts 里的 https 页面。 */
  private requireOfficial(value: string): URL {
    const url = URL.canParse(value) ? new URL(value) : null;
    const official =
      url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      this.options.loginHosts.some(
        (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
      );
    if (url && official) return url;
    this.problems.push(
      t(
        `登录页 ${url?.host ?? ""} 不是 https，或者不在 descriptor.loginHosts 里`,
        `The sign-in page ${url?.host ?? ""} is not https or not in descriptor.loginHosts`,
      ),
    );
    throw new ConnectorError("login-failed");
  }

  private async beginLease(signal: AbortSignal): Promise<{ lease: string; secrets: WireSecrets }> {
    while (this.lease && this.lease.expiresAt > Date.now()) {
      signal.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    this.lease = { id: randomUUID(), expiresAt: Date.now() + LEASE_MS };
    return { lease: this.lease.id, secrets: structuredClone(this.secrets) };
  }

  private endLease(id: string): void {
    const valid = this.lease?.id === id && this.lease.expiresAt > Date.now();
    if (this.lease?.id === id) this.lease = null;
    if (valid) return;
    this.problems.push(
      t(
        "secrets 的 lease 不对，或超过 60 秒才提交",
        "wrong secrets lease, or committed after 60 s",
      ),
    );
    throw new ConnectorError("conflict");
  }
}

type Text = { "zh-CN": string; "en-US": string };

/** 等浏览器跳回来，规则和 Mcode 相同：只认自己给出的 state。 */
async function listenForCallback() {
  const state = randomBytes(24).toString("base64url");
  const code = Promise.withResolvers<string>();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback" || url.searchParams.get("state") !== state) {
      response.writeHead(404).end();
      return;
    }
    const given = url.searchParams.get("code");
    response
      .writeHead(200, { "content-type": "text/plain; charset=utf-8" })
      .end(t("可以关掉这个页面了。", "You can close this page."));
    if (given) code.resolve(given);
    else code.reject(new ConnectorError("login-denied"));
  });
  void code.promise.catch(() => undefined);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return { server, redirectUri: `http://127.0.0.1:${port}/callback`, state, code: code.promise };
}

/** 对方没做对的事，和这一步自己的失败合在一起说。 */
export function withProblems(host: HostSide, error: unknown): unknown {
  if (host.problems.length === 0) return error;
  const problems = host.problems.splice(0);
  return new CheckFailure(
    error instanceof CheckFailure ? [...problems, ...error.problems] : problems,
  );
}
