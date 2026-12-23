import { ConnectorError } from "@mcode/shared";
import type {
  ConnectorContext,
  ConnectorPrompter,
  ConnectorSecrets,
  ConnectorSignInRequest,
  ConnectorSignInResult,
} from "../connectors/driver.js";
import type { DingtalkDriverOptions } from "./contract.js";
import {
  grantStates,
  MESSAGES_GRANT,
  readCredential,
  readMessagesEntry,
  SEND_GRANT,
  type SendEntry,
} from "./credentials.js";
import { type DocumentsSignInResult, DocumentsSignIn } from "./documentsSignIn.js";
import { type MessagesSignInResult, signInToMessages } from "./messagesSignIn.js";
import { isGrantService } from "./tools.js";

/**
 * 一次登录。文档和消息是钉钉的两套授权，各登录一次：先文档，再消息。只勾选一种时只走那一种；
 * 少了几项不影响其余的，原因写在 issue 里，缺的以后可以再补。已经能收消息、只补发送时，不用再扫码。
 */
export async function signIn(
  options: DingtalkDriverOptions & { mcpOrigin: string },
  request: ConnectorSignInRequest,
  prompter: ConnectorPrompter,
  context: ConnectorContext,
): Promise<ConnectorSignInResult> {
  const current = request.current ?? {};
  const documentsSignIn = new DocumentsSignIn(options.mcpOrigin, request, prompter, context);
  const documents = request.grants.some(isGrantService) ? await documentsSignIn.run() : null;

  let messages: MessagesSignInResult | null = null;
  let failure = documents?.failure ?? null;
  let unverified = false;
  const wantsSend = request.grants.includes(SEND_GRANT);
  const needsLogin = wantsSend && readMessagesEntry(current) === null;
  if (request.grants.includes(MESSAGES_GRANT) || needsLogin) {
    const person = documents?.identity ?? (await documentsSignIn.currentIdentity());
    try {
      messages = await signInToMessages(options, prompter, context, person?.key ?? null);
      // 文档的令牌问不出“我是谁”时，没有办法核对两边是不是同一个人。
      const separate = documents !== null || readCredential(current, "doc") !== null;
      unverified = separate && !person?.key;
    } catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof ConnectorError)) throw error;
      context.logger.warn("dingtalk-grant-skipped", { service: MESSAGES_GRANT, code: error.code });
      failure = error;
    }
  }
  const secrets: ConnectorSecrets = {
    ...documents?.secrets,
    ...(messages ? { [MESSAGES_GRANT]: messages.entry } : keepMessages(current, documents)),
  };
  const entry = readMessagesEntry({ ...current, ...secrets });
  if (wantsSend && entry) secrets[SEND_GRANT] = { agreedAt: context.now() } satisfies SendEntry;
  // 这次一项也没连上，就是失败。
  if (failure && Object.values(secrets).every((value) => value === null)) throw failure;
  return {
    identity: {
      // 只补发送时没有重新登录，用已有的登录说明是谁。
      key: (messages ?? documents)?.identity.key ?? (documents ? null : (entry?.profile ?? null)),
      name: messages?.identity.name ?? documents?.identity.name ?? null,
      organization: messages?.identity.organization ?? documents?.identity.organization ?? null,
    },
    grants: grantStates({ ...current, ...secrets }),
    secrets,
    note: null,
    ...(failure ? { issue: failure.toIssue() } : {}),
    ...(unverified ? { unverified } : {}),
  };
}

/** 重新登录文档的确定是另一个人时，原来那个人的消息登录不能留下来混用。 */
function keepMessages(
  current: ConnectorSecrets,
  documents: DocumentsSignInResult | null,
): ConnectorSecrets {
  const profile = readMessagesEntry(current)?.profile;
  const key = documents?.identity.key ?? null;
  const other = profile !== undefined && key !== null && key !== profile;
  return other ? { [MESSAGES_GRANT]: null, [SEND_GRANT]: null } : {};
}
