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
  type Agreement,
  EDIT_GRANT,
  grantStates,
  MESSAGES_GRANT,
  readCredential,
  readMessagesEntry,
  SEND_GRANT,
} from "./credentials.js";
import { DocumentsSignIn } from "./documentsSignIn.js";
import { type MessagesSignInResult, signInToMessages } from "./messagesSignIn.js";
import { isGrantService } from "./tools.js";

/**
 * 一次登录。文档和消息是钉钉的两套授权：先文档，每同意一项存一项；再消息。只勾选一种时只走那一种；
 * 少了几项不影响其余的，原因写在 issue 里，缺的以后可以再补。发送消息和修改文档只记下用户的同意：
 * 已经有对应的登录、只补这两项时，不用再扫码。
 */
export async function signIn(
  options: DingtalkDriverOptions & { mcpOrigin: string },
  request: ConnectorSignInRequest,
  prompter: ConnectorPrompter,
  context: ConnectorContext,
): Promise<ConnectorSignInResult> {
  const wantsSend = request.grants.includes(SEND_GRANT);
  const needsMessages =
    request.grants.includes(MESSAGES_GRANT) ||
    (wantsSend && readMessagesEntry(request.current ?? {}) === null);
  const documentsSignIn = new DocumentsSignIn(
    options.mcpOrigin,
    request,
    prompter,
    context,
    Number(needsMessages),
  );
  const documents = request.grants.some(isGrantService) ? await documentsSignIn.run() : null;
  const held: ConnectorSecrets = { ...request.current, ...documents?.secrets };

  let messages: MessagesSignInResult | null = null;
  let failure = documents?.failure ?? null;
  // 没有重新登录就不会换人，明确说不用用户核对。
  let unverified = documents ? documents.unverified : false;
  if (needsMessages) {
    const person = documents?.identity ?? (await documentsSignIn.currentIdentity());
    try {
      messages = await signInToMessages(options, prompter, context, {
        expected: person?.key ?? null,
        position: documentsSignIn.steps + 1,
      });
      // 文档的令牌问不出“我是谁”时，没有办法核对两边是不是同一个人。
      if (readCredential(held, "doc") && !person?.key) unverified = true;
    } catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof ConnectorError)) throw error;
      context.logger.warn("dingtalk-grant-skipped", { service: MESSAGES_GRANT, code: error.code });
      failure = error;
    }
  }
  // 文档的几项已经存过，这里只有还没存的。
  const secrets: ConnectorSecrets = messages ? { [MESSAGES_GRANT]: messages.entry } : {};
  const entry = readMessagesEntry({ ...held, ...secrets });
  const agreement: Agreement = { agreedAt: context.now() };
  if (wantsSend && entry) secrets[SEND_GRANT] = agreement;
  if (request.grants.includes(EDIT_GRANT) && readCredential(held, "doc"))
    secrets[EDIT_GRANT] = agreement;
  // 这次一项也没连上，就是失败。
  const gained = { ...documents?.secrets, ...secrets };
  if (failure && Object.values(gained).every((value) => value === null)) throw failure;
  // 只补同意时没有重新登录，用已有的登录说明是谁。
  const known =
    documents || messages
      ? null
      : (entry?.profile ?? (await documentsSignIn.currentIdentity())?.key ?? null);
  return {
    identity: {
      key: (messages ?? documents)?.identity.key ?? known,
      name: messages?.identity.name ?? documents?.identity.name ?? null,
      organization: messages?.identity.organization ?? documents?.identity.organization ?? null,
    },
    grants: grantStates({ ...held, ...secrets }),
    secrets,
    note: null,
    ...(failure ? { issue: failure.toIssue() } : {}),
    ...(unverified === undefined ? {} : { unverified }),
  };
}
