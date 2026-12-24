import { ConnectorError, type ConnectorText } from "@mcode/shared";
import type {
  ConnectorContext,
  ConnectorIdentity,
  ConnectorPrompter,
  ConnectorSecrets,
  ConnectorSignInRequest,
} from "../connectors/driver.js";
import { createRequestPacer } from "../connectors/driverKit.js";
import { beginAuthorization, type ServiceCredential } from "./authorization.js";
import { readCredential, readEntry, readMessagesEntry, type ServiceEntry } from "./credentials.js";
import { grantTitle } from "./descriptor.js";
import { ToolFailure } from "./failures.js";
import { readOwnProfile } from "./profile.js";
import { DINGTALK_PACE } from "./toolCaller.js";
import { type CallOptions, ToolClient } from "./toolClient.js";
import { readToolResult } from "./toolResult.js";
import {
  type DingtalkService,
  GRANT_SERVICES,
  type GrantService,
  READ_ONLY_TOOLS,
} from "./tools.js";

export interface DocumentsSignInResult {
  identity: ConnectorIdentity;
  secrets: ConnectorSecrets;
  /** 有一项没授权成的原因；其余的照常保存。 */
  failure: ConnectorError | null;
  /** 有单独授权的项，平台却没有说明是谁登录的：可能换过人，要请用户自己确认。 */
  unverified: boolean;
}

/**
 * 读文档的登录。先授权 doc，再试它的令牌能不能直接用于其他服务；不能用的才逐项打开浏览器。
 * 已经连接、只补其他授权时不动原来的 doc。
 */
export class DocumentsSignIn {
  private readonly pacer = createRequestPacer(DINGTALK_PACE);
  private readonly current: ConnectorSecrets;
  /** 用户这次勾选的，按固定顺序；doc 在最前面。 */
  private readonly requested: GrantService[];
  private readonly secrets: ConnectorSecrets = {};
  private identity: ConnectorIdentity = { key: null, name: null, organization: null };
  private unverified = false;

  constructor(
    private readonly mcpOrigin: string,
    request: ConnectorSignInRequest,
    private readonly prompter: ConnectorPrompter,
    private readonly context: ConnectorContext,
  ) {
    this.current = request.current ?? {};
    this.requested = GRANT_SERVICES.filter((service) => request.grants.includes(service));
  }

  async run(): Promise<DocumentsSignInResult> {
    const existing = readCredential(this.current, "doc")?.credential;
    const supplementing = existing !== undefined && !this.requested.includes("doc");
    this.prompter.working();
    const doc = supplementing ? existing : await this.signInToDocuments();
    this.identity = await this.identify(doc);
    const separate: GrantService[] = [];
    for (const service of this.requested) {
      if (service === "doc") continue;
      if (await this.accepts(service, doc.accessToken)) this.secrets[service] = { kind: "shared" };
      else separate.push(service);
    }
    const failure = await this.authorizeEach(separate);
    return {
      identity: this.identity,
      secrets: this.secrets,
      failure,
      unverified: this.unverified,
    };
  }

  /** 已经连接的文档登录是谁；没有连接、令牌过期或查不到时为 null。 */
  async currentIdentity(): Promise<ConnectorIdentity | null> {
    const held = readCredential(this.current, "doc");
    if (!held) return null;
    const identity = await this.identify(held.credential);
    return identity.key === null ? null : identity;
  }

  private async signInToDocuments(): Promise<ServiceCredential> {
    const credential = await this.authorize("doc", {
      "zh-CN": `第 1 项：${grantTitle("doc")["zh-CN"]}`,
      "en-US": `Step 1: ${grantTitle("doc")["en-US"]}`,
    });
    await this.confirmDocuments(credential.accessToken);
    this.secrets.doc = own(credential);
    // 重新登录的可能是另一个人：别的服务单独存的旧令牌不能留下来混用。
    for (const service of GRANT_SERVICES) {
      if (service === "doc") continue;
      const entry = readEntry(this.current, service);
      this.secrets[service] = entry?.kind === "own" ? null : entry;
    }
    return credential;
  }

  /** 真的调用一次：管理员关掉这种连接时，授权页可能照常通过，到调用时才拒绝。 */
  private async confirmDocuments(token: string): Promise<void> {
    try {
      await this.withClient("doc", token, async (client, call) =>
        readToolResult(await client.callTool("list_nodes", { pageSize: 1 }, call), false),
      );
    } catch (error) {
      this.context.signal.throwIfAborted();
      if (!(error instanceof ToolFailure)) throw error;
      if (error.kind === "unauthorized") throw new ConnectorError("login-failed");
      if (error.kind === "final") throw error;
      // 断网、限流和平台故障不说明授权有问题，登录照常完成，之后同步时再试。
      this.context.logger.warn("dingtalk-sign-in-unconfirmed", { code: error.code });
    }
  }

  /** doc 的令牌能不能直接用于这个服务。试不出来就当作不能，让用户单独同意一次。 */
  private async accepts(service: GrantService, token: string): Promise<boolean> {
    // 上次试过能列工具，真正调用时却被拒绝。
    if (readEntry(this.current, service)?.kind === "separate") return false;
    try {
      const names = await this.withClient(service, token, (client, call) =>
        client.listToolNames(call),
      );
      return READ_ONLY_TOOLS[service].every((tool) => names.has(tool));
    } catch (error) {
      this.context.signal.throwIfAborted();
      this.context.logger.info("dingtalk-token-not-shared", {
        service,
        code: error instanceof ConnectorError ? error.code : "internal",
      });
      return false;
    }
  }

  /** 逐项打开浏览器。用户拒绝或某一项失败时继续下一项，缺的以后可以再补。 */
  private async authorizeEach(services: readonly GrantService[]): Promise<ConnectorError | null> {
    let failure: ConnectorError | null = null;
    const total = this.requested.length;
    const before = total - services.length;
    for (const [index, service] of services.entries()) {
      const position = before + index + 1;
      const title = grantTitle(service);
      try {
        const credential = await this.authorize(service, {
          "zh-CN": `第 ${position} 项，共 ${total} 项：${title["zh-CN"]}`,
          "en-US": `Step ${position} of ${total}: ${title["en-US"]}`,
        });
        await this.confirmSamePerson(credential);
        this.secrets[service] = own(credential);
      } catch (error) {
        this.context.signal.throwIfAborted();
        if (!(error instanceof ConnectorError)) throw error;
        failure = error;
        this.context.logger.warn("dingtalk-grant-skipped", { service, code: error.code });
      }
    }
    return failure;
  }

  /**
   * 每一项都会重新打开登录页，用户可能换了人或选了另一个组织。混在一起的话，这一类内容会用
   * 别的身份去读、去改，所以不保存；两边有一边问不出是谁时没法比，照常保存，请用户自己确认。
   */
  private async confirmSamePerson(credential: ServiceCredential): Promise<void> {
    const identity = await this.identify(credential);
    if (!identity.key || !this.identity.key) this.unverified = true;
    else if (identity.key !== this.identity.key) throw new ConnectorError("account-mismatch");
    if (!this.identity.key) this.identity = identity;
  }

  private async authorize(service: GrantService, title: ConnectorText): Promise<ServiceCredential> {
    const { fetch, signal } = this.context;
    const callback = await this.prompter.prepareCallback();
    const pending = await beginAuthorization(
      { mcpOrigin: this.mcpOrigin, fetch, now: () => this.context.now(), signal },
      service,
      callback,
    );
    // 已经连了消息，或前面刚授权过一项，都要选同一个组织。
    const first = service === "doc" && readMessagesEntry(this.current) === null;
    // 后面几项多半不用再登录，只在第一项说明公司自己的登录页怎么走。
    const signIn = service === "doc";
    const { code } = await this.prompter.browser({
      title,
      description: {
        "zh-CN": `在钉钉官方页面登录，选择${first ? "要连接的组织" : "同一个组织"}，然后点同意，完成后会自动继续。${signIn ? "公司有自己的登录页时，点“扫码登录”，在二维码下面往下翻，点“企业账号”，再填组织代码。" : ""}`,
        "en-US": `Sign in on DingTalk's official page, choose ${first ? "the organization to connect" : "the same organization"} and approve. Mcode then continues automatically.${signIn ? " If your company has its own sign-in page, choose “扫码登录” (scan to sign in), scroll down below the QR code, choose “企业账号” (enterprise account) and enter your organization code." : ""}`,
      },
      url: pending.url,
    });
    return pending.complete(code);
  }

  /** 令牌不能用于通讯录时拿不到姓名和组织，不为此多要一次授权。 */
  private async identify({ accessToken }: ServiceCredential): Promise<ConnectorIdentity> {
    try {
      const body = await this.withClient("contact", accessToken, async (client, call) =>
        readToolResult(await client.callTool("get_current_user_profile", {}, call), false),
      );
      const { corpId, userId, name, organization } = readOwnProfile(body);
      return { key: corpId && userId ? `${corpId}:${userId}` : null, name, organization };
    } catch {
      this.context.signal.throwIfAborted();
      return { key: null, name: null, organization: null };
    }
  }

  private async withClient<T>(
    service: DingtalkService,
    token: string,
    task: (client: ToolClient, call: CallOptions) => Promise<T>,
  ): Promise<T> {
    const { appVersion, fetch, signal } = this.context;
    const client = new ToolClient({
      mcpOrigin: this.mcpOrigin,
      service,
      appVersion,
      fetch,
      pacer: this.pacer,
      token: async () => token,
    });
    try {
      return await task(client, { priority: "interactive", signal });
    } finally {
      await client.close();
    }
  }
}

function own(credential: ServiceCredential): ServiceEntry {
  return { kind: "own", credential };
}
