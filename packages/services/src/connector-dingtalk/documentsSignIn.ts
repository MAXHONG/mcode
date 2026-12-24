import { ConnectorError } from "@mcode/shared";
import type {
  ConnectorContext,
  ConnectorIdentity,
  ConnectorPrompter,
  ConnectorSecrets,
  ConnectorSignInRequest,
} from "../connectors/driver.js";
import { createRequestPacer } from "../connectors/driverKit.js";
import { beginAuthorization, type ServiceCredential } from "./authorization.js";
import {
  grantStates,
  MESSAGES_GRANT,
  readCredential,
  readEntry,
  readMessagesEntry,
  SEND_GRANT,
  type ServiceEntry,
} from "./credentials.js";
import { grantTitle } from "./descriptor.js";
import { ToolFailure } from "./failures.js";
import { readOwnProfile } from "./profile.js";
import { isObject, type JsonObject, optionalText } from "./shape.js";
import { DINGTALK_PACE, ToolCaller } from "./toolCaller.js";
import { type CallOptions, ToolClient } from "./toolClient.js";
import { readToolResult } from "./toolResult.js";
import { type DingtalkService, GRANT_SERVICES, type GrantService } from "./tools.js";

const UNKNOWN: ConnectorIdentity = { key: null, name: null, organization: null };

export interface DocumentsSignInResult {
  identity: ConnectorIdentity;
  /** 这次拿到的，每一项都已经交给 request.save 存过。 */
  secrets: ConnectorSecrets;
  /** 有一项没授权成的原因；其余的照常保存。 */
  failure: ConnectorError | null;
  /** 见 ConnectorSignInResult.unverified。 */
  unverified: boolean | undefined;
}

/**
 * 读文档的登录。钉钉每个服务的令牌不通用，要一项一项打开官方页面同意；同意一项存一项，doc 最先，有了
 * 它就算连上了。已经连接、只补其他授权时不动原来的 doc。
 */
export class DocumentsSignIn {
  private readonly pacer = createRequestPacer(DINGTALK_PACE);
  private readonly current: ConnectorSecrets;
  /** 用户这次勾选的，按固定顺序；doc 在最前面。原来的 doc 登录失效了的，也要重新登录它。 */
  private requested: GrantService[];
  private readonly secrets: ConnectorSecrets = {};
  private identity = UNKNOWN;
  /** 有单独授权的一项核对不了是谁登录的：可能换过人，要请用户自己确认。 */
  private unverified = false;
  /** “我的文档”是哪一处，null 表示平台没有说。只在这次登录里比较，不保存、不写日志。 */
  private myDocuments: string | null | undefined;
  /** 这次刚登录的 doc 令牌；沿用原来的登录时为 null。 */
  private documentsToken: string | null = null;

  /** laterSteps 是文档之后还要登录几次，算进“第几项，共几项”。 */
  constructor(
    private readonly mcpOrigin: string,
    private readonly request: ConnectorSignInRequest,
    private readonly prompter: ConnectorPrompter,
    private readonly context: ConnectorContext,
    private readonly laterSteps: number,
  ) {
    this.current = request.current ?? {};
    this.requested = GRANT_SERVICES.filter((service) => request.grants.includes(service));
  }

  /** 文档这边要登录几次。 */
  get steps(): number {
    return this.requested.length;
  }

  async run(): Promise<DocumentsSignInResult> {
    this.prompter.working();
    if (this.requested.includes("doc") || !(await this.recallDocuments())) {
      this.requested = ["doc", ...this.requested.filter((service) => service !== "doc")];
      await this.signInToDocuments();
    }
    const failure = await this.authorizeOthers();
    return {
      identity: this.identity,
      secrets: this.secrets,
      failure,
      unverified: this.unverifiedSoFar(),
    };
  }

  /** 已经连接的文档登录是谁；没有连接、已经失效或查不到时为 null。 */
  async currentIdentity(): Promise<ConnectorIdentity | null> {
    await this.recallDocuments();
    return this.identity.key === null ? null : this.identity;
  }

  /**
   * 用已经连接的文档登录问清是谁、“我的文档”是哪一处，后面几项拿来核对。过期的令牌先换新，不然问不出来，
   * 换了人也发现不了。没有连接或已经失效时返回 false；断网、限流时问不清的，登录照常往下走。
   */
  private async recallDocuments(): Promise<boolean> {
    const { secrets } = this.request;
    if (!secrets || !readCredential(this.current, "doc")) return false;
    const { signal } = this.context;
    const caller = new ToolCaller(
      {
        ...this.context,
        secrets,
        // 取消登录时不能打断刷新，否则会丢掉平台已经换发的令牌。
        signal: new AbortController().signal,
        reportGrants: () => undefined,
      },
      this.mcpOrigin,
    );
    try {
      const call = { priority: "interactive", signal } as const;
      const { nodes } = await caller.call("doc", "list_nodes", { pageSize: 1 }, call);
      this.myDocuments = workspaceOf(nodes);
      this.identity = await this.identify(() => caller.ownProfile(signal));
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ConnectorError)) throw error;
      return error.code !== "signed-out" && error.code !== "permission-missing";
    } finally {
      await caller.close();
    }
    return true;
  }

  private async signInToDocuments(): Promise<void> {
    const credential = await this.authorize("doc");
    this.documentsToken = credential.accessToken;
    await this.confirmDocuments(credential.accessToken);
    this.identity = await this.identifyBy(credential);
    const secrets: ConnectorSecrets = {
      doc: own(credential),
      ...withoutOtherMessages(this.current, this.identity),
    };
    // 重新登录的可能是另一个人：别的服务单独存的旧令牌不能留下来混用。
    for (const service of GRANT_SERVICES)
      if (service !== "doc" && readEntry(this.current, service)?.kind === "own")
        secrets[service] = null;
    await this.save(secrets);
  }

  /** 真的调用一次：管理员关掉这种连接时，授权页可能照常通过，到调用时才拒绝。 */
  private async confirmDocuments(token: string): Promise<void> {
    try {
      this.myDocuments = await this.findMyDocuments(token);
    } catch (error) {
      this.context.signal.throwIfAborted();
      if (!(error instanceof ToolFailure)) throw error;
      if (error.kind === "unauthorized") throw new ConnectorError("login-failed");
      if (error.kind === "final") throw error;
      // 断网、限流和平台故障不说明授权有问题，登录照常完成，之后同步时再试。
      this.context.logger.warn("dingtalk-sign-in-unconfirmed", { code: error.code });
    }
  }

  /** 逐项打开授权页。用户拒绝或某一项失败时继续下一项，缺的以后可以再补。 */
  private async authorizeOthers(): Promise<ConnectorError | null> {
    let failure: ConnectorError | null = null;
    for (const service of this.requested) {
      if (service === "doc") continue;
      let credential: ServiceCredential;
      try {
        credential = await this.authorize(service);
        await this.confirmSamePerson(service, credential);
      } catch (error) {
        this.context.signal.throwIfAborted();
        if (!(error instanceof ConnectorError)) throw error;
        failure = error;
        this.context.logger.warn("dingtalk-grant-skipped", { service, code: error.code });
        continue;
      }
      // 存不了时整次登录结束，不能当成只是这一项没授权。
      await this.save({ [service]: own(credential) });
    }
    return failure;
  }

  private async save(secrets: ConnectorSecrets): Promise<void> {
    Object.assign(this.secrets, secrets);
    const unverified = this.unverifiedSoFar();
    await this.request.save({
      identity: this.identity,
      grants: grantStates({ ...this.current, ...this.secrets }),
      secrets,
      note: null,
      ...(unverified === undefined ? {} : { unverified }),
    });
  }

  /** doc 重新登录过、又问不出是谁时不下结论：是不是原有的账号只有核心知道。 */
  private unverifiedSoFar(): boolean | undefined {
    if (this.unverified) return true;
    return this.secrets.doc && !this.identity.key ? undefined : false;
  }

  /**
   * 每一项都会重新打开登录页，用户可能换了人或选了另一个组织。混在一起的话，这一类内容会用别的身份去读、
   * 去改，所以不保存。通讯录多半不认 doc 的令牌，这时知识库列表这一项改为比较“我的文档”是不是同一处。
   * 还是说不清的照常保存，请用户自己确认：两边的编号是不是同一种写法没有文档，不一样不能断定换了人。
   */
  private async confirmSamePerson(
    service: GrantService,
    credential: ServiceCredential,
  ): Promise<void> {
    const { key } = this.identity.key ? await this.identifyBy(credential) : UNKNOWN;
    if (key && key !== this.identity.key) throw new ConnectorError("account-mismatch");
    if (key || (service === "wiki" && (await this.sharesMyDocuments(credential)))) return;
    this.unverified = true;
  }

  private async sharesMyDocuments(wiki: ServiceCredential): Promise<boolean> {
    try {
      // 刚登录时没问成的再问一次。
      if (this.myDocuments === undefined && this.documentsToken)
        this.myDocuments = await this.findMyDocuments(this.documentsToken);
      if (!this.myDocuments) return false;
      const args = { wikiSpaceType: "myWikiSpace" };
      const { wikiSpaces } = await this.withClient("wiki", wiki.accessToken, async (client, call) =>
        readToolResult(await client.callTool("list_wikiSpaces", args, call), false),
      );
      return workspaceOf(wikiSpaces) === this.myDocuments;
    } catch {
      this.context.signal.throwIfAborted();
      return false;
    }
  }

  private async findMyDocuments(token: string): Promise<string | null> {
    const { nodes } = await this.withClient("doc", token, async (client, call) =>
      readToolResult(await client.callTool("list_nodes", { pageSize: 1 }, call), false),
    );
    return workspaceOf(nodes);
  }

  private async authorize(service: GrantService): Promise<ServiceCredential> {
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
    const title = grantTitle(service);
    const position = this.requested.indexOf(service) + 1;
    const total = this.requested.length + this.laterSteps;
    const { code } = await this.prompter.browser({
      title: {
        "zh-CN": `第 ${position} 项，共 ${total} 项：${title["zh-CN"]}`,
        "en-US": `Step ${position} of ${total}: ${title["en-US"]}`,
      },
      description: {
        "zh-CN": `在钉钉官方页面登录，选择${first ? "要连接的组织" : "同一个组织"}，然后点同意，完成后会自动继续。${signIn ? "公司有自己的登录页时，点“扫码登录”，在二维码下面往下翻，点“企业账号”，再填组织代码。" : ""}`,
        "en-US": `Sign in on DingTalk's official page, choose ${first ? "the organization to connect" : "the same organization"} and approve. Mcode then continues automatically.${signIn ? " If your company has its own sign-in page, choose “扫码登录” (scan to sign in), scroll down below the QR code, choose “企业账号” (enterprise account) and enter your organization code." : ""}`,
      },
      url: pending.url,
      remaining: total - position,
    });
    return pending.complete(code);
  }

  private identifyBy({ accessToken }: ServiceCredential): Promise<ConnectorIdentity> {
    return this.identify(() =>
      this.withClient("contact", accessToken, async (client, call) =>
        readToolResult(await client.callTool("get_current_user_profile", {}, call), false),
      ),
    );
  }

  /** 令牌不能用于通讯录时拿不到姓名和组织，不为此多要一次授权。 */
  private async identify(ask: () => Promise<JsonObject>): Promise<ConnectorIdentity> {
    try {
      const { corpId, userId, name, organization } = readOwnProfile(await ask());
      return { key: corpId && userId ? `${corpId}:${userId}` : null, name, organization };
    } catch {
      this.context.signal.throwIfAborted();
      return UNKNOWN;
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

/** 列表里第一项所在的空间；是空的、或平台没有写时为 null。 */
function workspaceOf(items: unknown): string | null {
  const first: unknown = Array.isArray(items) ? items[0] : null;
  return isObject(first) ? optionalText(first, "workspaceId") : null;
}

/** 重新登录文档的确定是另一个人时，原来那个人的消息登录不能留下来混用。 */
function withoutOtherMessages(
  current: ConnectorSecrets,
  { key }: ConnectorIdentity,
): ConnectorSecrets {
  const profile = readMessagesEntry(current)?.profile;
  const other = profile !== undefined && key !== null && key !== profile;
  return other ? { [MESSAGES_GRANT]: null, [SEND_GRANT]: null } : {};
}
