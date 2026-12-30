import { randomUUID } from "node:crypto";
import {
  ConnectorError,
  type ConnectorFormField,
  type ConnectorLogin,
  type ConnectorLoginStep,
} from "@mcode/shared";
import { untilAborted } from "./abort.js";
import type { ConnectorProgress, ConnectorPrompter } from "./driver.js";
import {
  type CallbackAnswer,
  type CallbackPage,
  listenForCallback,
  type LoginCallback,
} from "./loginCallback.js";

interface LoginFlowOptions {
  connectorId: string;
  accountId: string | null;
  grants: readonly string[];
  loginHosts: readonly string[];
  stepMs: number;
  onChanged(): void;
}

/** 浏览器最多停这么久等下一步，再久就像是卡住了。 */
const ANSWER_WITHIN_MS = 15_000;

/** 一次登录当前走到哪一步。全部只在内存里：应用重启后没完成的登录作废。 */
export class LoginFlow {
  readonly id = randomUUID();
  private step: ConnectorLoginStep = { kind: "working" };
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  /** 正在等浏览器跳回来。 */
  private callback: LoginCallback | null = null;
  /** 浏览器已经跳回来了，停着等下一步。 */
  private answering: { callback: LoginCallback; timer: NodeJS.Timeout } | null = null;
  private form: {
    fields: readonly ConnectorFormField[];
    submit(values: Record<string, string>): void;
  } | null = null;
  private consent: (() => void) | null = null;
  private connected = false;
  private cancelled = false;

  constructor(private readonly options: LoginFlowOptions) {}

  get connectorId(): string {
    return this.options.connectorId;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  view(): ConnectorLogin {
    return {
      id: this.id,
      connectorId: this.options.connectorId,
      accountId: this.options.accountId,
      grants: [...this.options.grants],
      step: this.step,
      ...(this.connected ? { connected: true } : {}),
    };
  }

  /** 等驱动走完登录。用户取消、过期或驱动不响应时立即结束，不等它。 */
  async run<T>(signIn: (prompter: ConnectorPrompter) => Promise<T>): Promise<T> {
    this.armExpiry();
    try {
      return await untilAborted(signIn(this.prompter()), this.signal);
    } finally {
      // 不管成不成功，马上关掉端口和计时。
      this.stopWaiting();
      // 登录已经有结果，驱动不能再改界面上的步骤。
      this.controller.abort(new ConnectorError("interrupted"));
    }
  }

  /** 已经有授权存下来了：这时取消只是不做剩下的几项。 */
  markConnected(): void {
    if (this.connected) return;
    this.connected = true;
    this.options.onChanged();
  }

  /** 登录有了结果，让还停着的浏览器也看到。 */
  report(page: CallbackPage): void {
    this.answer({ kind: "page", page });
  }

  /** 登录已经成了，还在做最后的事；这时不会过期，也不能取消。 */
  settling(progress: ConnectorProgress): void {
    this.step = { kind: "working", progress };
    this.options.onChanged();
  }

  finish(step: Extract<ConnectorLoginStep, { kind: "succeeded" | "failed" }>): void {
    if (step.kind === "failed") this.report({ kind: this.cancelled ? "cancelled" : "failed" });
    this.step = step;
    this.options.onChanged();
  }

  cancel(): void {
    this.cancelled = true;
    this.abort(new ConnectorError("interrupted"));
  }

  /** 马上结束，不管驱动接不接得住。 */
  abort(reason: unknown): void {
    this.controller.abort(reason);
  }

  submitAddress(address: string): void {
    if (this.step.kind !== "browser" || !this.callback) throw new ConnectorError("conflict");
    this.callback.submit(address);
  }

  submitForm(values: Readonly<Record<string, string>>): void {
    if (!this.form) throw new ConnectorError("conflict");
    const { fields, submit } = this.form;
    const known = new Set(fields.map((field) => field.key));
    if (Object.keys(values).some((key) => !known.has(key)))
      throw new ConnectorError("invalid-request");
    // 粘贴来的密钥常带首尾空白。
    const entries = fields.map(({ key }) => [key, (values[key] ?? "").trim()] as const);
    const filled = Object.fromEntries(entries);
    if (fields.some((field) => field.required && !filled[field.key]))
      throw new ConnectorError("invalid-request");
    submit(filled);
  }

  submitConsent(): void {
    if (!this.consent) throw new ConnectorError("conflict");
    this.consent();
  }

  private prompter(): ConnectorPrompter {
    return {
      scan: (step) => {
        const url = this.officialUrl(step.url);
        const latest = Date.now() + this.options.stepMs;
        this.showInMcode({
          kind: "scan",
          title: step.title,
          description: step.description,
          url,
          userCode: step.userCode,
          expiresAt: Math.min(step.expiresAt, latest),
        });
      },
      prepareCallback: async () => {
        this.signal.throwIfAborted();
        this.callback?.close();
        this.callback = null;
        const callback = await listenForCallback();
        if (this.signal.aborted) {
          callback.close();
          throw this.signal.reason;
        }
        this.callback = callback;
        return { redirectUri: callback.redirectUri, state: callback.state };
      },
      browser: async (step) => {
        const callback = this.callback;
        const url = this.officialUrl(step.url);
        const given = new Set(new URL(url).searchParams.values());
        // 少了 state 就认不出跳回来的是不是这次登录；少了地址浏览器回不来。
        if (!callback || !given.has(callback.state) || !given.has(callback.redirectUri))
          throw this.fail();
        this.signal.throwIfAborted();
        const continued = this.answer({ kind: "next", url });
        this.show({
          kind: "browser",
          title: step.title,
          description: step.description,
          url,
          callbackUrl: callback.redirectUri,
          expiresAt: Date.now() + this.options.stepMs,
          ...(continued ? { continued } : {}),
        });
        try {
          return { code: await untilAborted(callback.code, this.signal) };
        } finally {
          // 用户拒绝了这一项时也一样：后面可能还有别的项。
          if (this.callback === callback) this.callback = null;
          this.holdBrowser(callback, step.remaining ?? 0);
          if (!this.signal.aborted) this.show({ kind: "working" });
        }
      },
      form: async (step) => {
        const answer = Promise.withResolvers<Record<string, string>>();
        this.form = { fields: step.fields, submit: answer.resolve };
        this.showInMcode({
          kind: "form",
          title: step.title,
          description: step.description,
          problem: step.problem,
          fields: step.fields.map((field) => ({ ...field })),
        });
        try {
          const values = await untilAborted(answer.promise, this.signal);
          this.show({ kind: "working" });
          return values;
        } finally {
          this.form = null;
        }
      },
      confirm: async (step) => {
        const answer = Promise.withResolvers<void>();
        this.consent = answer.resolve;
        this.showInMcode({
          kind: "confirm",
          title: step.title,
          description: step.description,
          action: step.action,
        });
        try {
          await untilAborted(answer.promise, this.signal);
          this.show({ kind: "working" });
        } finally {
          this.consent = null;
        }
      },
      working: (progress) => this.show({ kind: "working", ...(progress ? { progress } : {}) }),
    };
  }

  /** 这一步要在 Mcode 里做，停着的浏览器不用再等。 */
  private showInMcode(step: ConnectorLoginStep): void {
    this.show(step);
    this.report({ kind: "step-done" });
  }

  private show(step: ConnectorLoginStep): void {
    this.signal.throwIfAborted();
    this.step = step;
    this.armExpiry();
    this.options.onChanged();
  }

  /** 每一步重新计时：扫两次码的登录不会因为第一次用得久而过期。 */
  private armExpiry(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(
      () => this.abort(new ConnectorError("login-expired")),
      this.options.stepMs,
    );
    this.timer.unref();
  }

  private stopWaiting(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.callback?.close();
    this.callback = null;
    this.form = null;
    this.consent = null;
  }

  private holdBrowser(callback: LoginCallback, remaining: number): void {
    const timer = setTimeout(() => this.report({ kind: "checking", remaining }), ANSWER_WITHIN_MS);
    timer.unref();
    this.answering = { callback, timer };
  }

  /** 回应停着的浏览器，并关掉那个端口。没有浏览器在等时返回 false。 */
  private answer(answer: CallbackAnswer): boolean {
    if (!this.answering) return false;
    const { callback, timer } = this.answering;
    this.answering = null;
    clearTimeout(timer);
    const answered = callback.reply(answer);
    callback.close();
    return answered;
  }

  /** 登录地址可能来自平台返回，只有官方域名的 https 页面才交给用户打开。 */
  private officialUrl(value: string): string {
    const url = URL.canParse(value) ? new URL(value) : null;
    const official =
      url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      this.options.loginHosts.some(
        (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
      );
    if (!url || !official) throw this.fail();
    return url.href;
  }

  /** 直接结束这次登录：驱动可能没有接住这里抛出的错误。 */
  private fail(): ConnectorError {
    const failure = new ConnectorError("login-failed");
    this.abort(failure);
    return failure;
  }
}
