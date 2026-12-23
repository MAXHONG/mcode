import { randomUUID } from "node:crypto";
import {
  ConnectorError,
  type ConnectorFormField,
  type ConnectorLogin,
  type ConnectorLoginStep,
} from "@mcode/shared";
import { untilAborted } from "./abort.js";
import type { ConnectorPrompter } from "./driver.js";
import { listenForCallback, type LoginCallback } from "./loginCallback.js";

interface LoginFlowOptions {
  connectorId: string;
  accountId: string | null;
  grants: readonly string[];
  loginHosts: readonly string[];
  stepMs: number;
  onChanged(): void;
}

/** 一次登录当前走到哪一步。全部只在内存里：应用重启后没完成的登录作废。 */
export class LoginFlow {
  readonly id = randomUUID();
  private step: ConnectorLoginStep = { kind: "working" };
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  private callback: LoginCallback | null = null;
  private form: {
    fields: readonly ConnectorFormField[];
    submit(values: Record<string, string>): void;
  } | null = null;
  private consent: (() => void) | null = null;

  constructor(private readonly options: LoginFlowOptions) {}

  get connectorId(): string {
    return this.options.connectorId;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  view(): ConnectorLogin {
    const step = this.step;
    return {
      id: this.id,
      connectorId: this.options.connectorId,
      accountId: step.kind === "succeeded" ? step.accountId : this.options.accountId,
      grants: [...this.options.grants],
      step,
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

  finish(step: Extract<ConnectorLoginStep, { kind: "succeeded" | "failed" }>): void {
    this.step = step;
    this.options.onChanged();
  }

  cancel(): void {
    this.controller.abort(new ConnectorError("interrupted"));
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
        this.show({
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
        this.show({
          kind: "browser",
          title: step.title,
          description: step.description,
          url,
          callbackUrl: callback.redirectUri,
          expiresAt: Date.now() + this.options.stepMs,
        });
        try {
          const code = await untilAborted(callback.code, this.signal);
          this.show({ kind: "working" });
          return { code };
        } finally {
          callback.close();
          if (this.callback === callback) this.callback = null;
        }
      },
      form: async (step) => {
        const answer = Promise.withResolvers<Record<string, string>>();
        this.form = { fields: step.fields, submit: answer.resolve };
        this.show({
          kind: "form",
          title: step.title,
          description: step.description,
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
        this.show({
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
      working: () => this.show({ kind: "working" }),
    };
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
      () => this.controller.abort(new ConnectorError("login-expired")),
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
    this.controller.abort(failure);
    return failure;
  }
}
