import { ConnectorError, type ConnectorSendRefusal } from "@mcode/shared";
import type { RemoteSendInput, RemoteSendResult } from "../../connectors/messages.js";
import { isObject, type JsonObject, optionalText } from "../shape.js";
import type { DwsClient, RunOptions } from "./client.js";
import { type DwsCommand, dws } from "./commands.js";
import { DwsFailure, readResult, stillRejected } from "./report.js";

/** dws 从 stdin 读正文的上限。 */
const MAX_BODY_BYTES = 256 * 1024;
const SEND_TIMEOUT_MS = 45_000;
/** 官方建议限流后等约 10 秒。 */
const THROTTLED_RETRY_MS = 10_000;

export interface Target {
  /** 会话（或话题）编号，或单聊对方的编号。 */
  to: { conversationId: string } | { personId: string };
  /** 引用哪条消息。 */
  replyTo: string | null;
}

/** 话题自己就是一个会话，发到它里面；话题里不支持引用。 */
export function targetOf(input: RemoteSendInput): Target {
  if (input.threadId !== null) return { to: { conversationId: input.threadId }, replyTo: null };
  return { to: { conversationId: input.conversationId }, replyTo: input.replyTo };
}

/**
 * 以本人名义发送一次。用户已经确认过内容和对象。
 *
 * 先预演，核对命令会发给谁、发几条、发什么，和要求的完全一致才真正发送。真正发送之后，只有能确定
 * 没发出去的才抛错；说不清的一律返回 unknown，不重发。
 */
export async function sendText(
  client: DwsClient,
  target: Target,
  { text, key }: { text: string; key: string },
  signal: AbortSignal,
  delay: (ms: number, signal: AbortSignal) => Promise<void>,
): Promise<RemoteSendResult> {
  const input = sendable(text);
  if (!input) throw new ConnectorError("invalid-request");
  if (Buffer.byteLength(input) > MAX_BODY_BYTES) throw refused("too-long");
  const options = { signal, priority: "interactive", input } as const;
  const command = commandFor(target, key);
  // 顺便确认登录、换掉快到期的令牌：发送途中才发现换不了令牌，就说不清有没有发出去了。
  await Promise.all([
    client.confirmSignedIn(options),
    rehearse(client, command, target, key, options),
  ]);
  try {
    return await sendOnce(client, command, target, options);
  } catch (error) {
    // 限流是在执行之前拒绝的；同一个去重值再试一次，即使推断错了平台也会去重。
    if (!(error instanceof DwsFailure) || error.kind !== "throttled") throw error;
    await delay(THROTTLED_RETRY_MS, signal);
    return sendOnce(client, command, target, options);
  }
}

/**
 * dws 会去掉首尾的空白，遇到零宽字符则整条拒绝。去掉看不出区别的这几种，预演核对的就是最终发出的样子；
 * 组合表情和波斯文里的连接符（U+200C、U+200D）去掉就变样了，留着由 dws 拒绝，让用户自己改。
 */
function sendable(text: string): string {
  return text.replace(/\u200b|\ufeff/gu, "").trim();
}

function commandFor({ to, replyTo }: Target, key: string): DwsCommand {
  return replyTo !== null && "conversationId" in to
    ? dws.reply(to.conversationId, replyTo, key)
    : dws.send(to, key);
}

/** 预演不会发送，失败可以放心抛错。 */
async function rehearse(
  client: DwsClient,
  command: DwsCommand,
  target: Target,
  key: string,
  options: RunOptions,
): Promise<void> {
  let plan: JsonObject;
  try {
    plan = await client.read(dws.rehearsed(command), options);
  } catch (error) {
    throw (error instanceof DwsFailure && refusalOf(error, target)) || error;
  }
  const { to, replyTo } = target;
  const args = plannedArguments(plan);
  const content = parseContent(args?.content);
  const receiver =
    "conversationId" in to
      ? args?.openConversationId === to.conversationId
      : args?.receiverOpenDingTalkId === to.personId;
  const matches =
    receiver &&
    args?.uuid === key &&
    content?.content === options.input &&
    (replyTo === null
      ? args?.msgType === "text"
      : args?.msgType === "reply" && content?.referenceOpenMessageId === replyTo);
  if (!matches) throw new ConnectorError("platform-changed");
}

/** 只认“不执行、只有一个动作”的预演。发送和回复的写法不一样。 */
function plannedArguments(plan: JsonObject): JsonObject | null {
  if (plan.dry_run === true && plan.executed === false && plan.actionCount === 1) {
    const [action] = Array.isArray(plan.actions) ? plan.actions : [];
    return isObject(action) && isObject(action.arguments) ? action.arguments : null;
  }
  if (plan.dryRun === true && plan.willSend === false)
    return isObject(plan.arguments) ? plan.arguments : null;
  return null;
}

function parseContent(value: unknown): JsonObject | null {
  if (typeof value !== "string") return null;
  try {
    const content: unknown = JSON.parse(value);
    return isObject(content) ? content : null;
  } catch {
    return null;
  }
}

async function sendOnce(
  client: DwsClient,
  command: DwsCommand,
  target: Target,
  options: RunOptions,
): Promise<RemoteSendResult> {
  options.signal.throwIfAborted();
  let started = false;
  try {
    const output = await client.run(dws.confirmed(command), {
      ...options,
      timeoutMs: SEND_TIMEOUT_MS,
      onStart: () => (started = true),
    });
    const body = readResult(output, client.now());
    const receipt = taskId(body);
    return receipt ? { state: "accepted", receipt } : { state: "unknown" };
  } catch (error) {
    if (!started) throw error;
    if (error instanceof DwsFailure) {
      if (error.kind === "unauthorized") {
        await client.confirmSignedIn(options);
        throw stillRejected(error);
      }
      const refusal = refusalOf(error, target);
      if (refusal || certainlyNotSent(error)) throw refusal ?? error;
    }
    client.logger.warn("dingtalk-send-unknown", {
      command: command.name,
      ...(error instanceof DwsFailure ? error.fields : {}),
    });
    return { state: "unknown" };
  }
}

/** 没有执行、被登录或权限挡住、被限流的，确定没有发出去；超时、服务器出错和进程被杀都说不清。 */
function certainlyNotSent(failure: DwsFailure): boolean {
  return (
    failure.report.neverSent ||
    ["throttled", "forbidden", "rejected"].includes(failure.kind) ||
    failure.code === "blocked-by-admin" ||
    failure.code === "permission-missing"
  );
}

const REFUSALS: ReadonlyArray<readonly [RegExp, ConnectorSendRefusal]> = [
  [/敏感|违规|内容安全/u, "blocked-content"],
  [/(?:内容|消息|长度).{0,6}(?:过长|超长|超过|超出)/u, "too-long"],
  [/(?:会话|群聊?).{0,4}(?:不存在|已解散)|不在(?:该|此|这个)?(?:群|会话)/u, "conversation-gone"],
  [/禁言|不允许发送|禁止发送/u, "not-allowed"],
];

/** 对方说明了不发的原因。dws 自己检查出来的退出码是 3；钉钉没有公开错误码，只能认文案，认不出来的不猜。 */
function refusalOf({ report }: DwsFailure, { to, replyTo }: Target): ConnectorError | null {
  const { exitCode, reason, message } = report;
  if (exitCode === 3) {
    if (replyTo !== null && message.includes("源消息")) return refused("quote-gone");
    // 正文里写了提醒某人用的特殊标记，或有 dws 不发的字符：组合表情的连接符、双向控制符。
    if (/占位符|Unicode/u.test(message)) return refused("unsupported-content");
    return "personId" in to ? refused("recipient-unavailable") : null;
  }
  if (reason !== "business_error") return null;
  const found = REFUSALS.find(([pattern]) => pattern.test(message));
  return found ? refused(found[1]) : null;
}

/** openTaskId 只表示平台收下了，不是送达。 */
function taskId(body: JsonObject): string | null {
  const receipt = isObject(body.sendReceipt) ? body.sendReceipt : {};
  const result = isObject(body.result) ? body.result : {};
  const inner = isObject(result.result) ? result.result : {};
  return (
    optionalText(receipt, "openTaskId") ??
    optionalText(result, "openTaskId") ??
    optionalText(inner, "openTaskId")
  );
}

/** 有了真正的消息编号才算送达。没查到、查询失败都还是“已提交”，不能因此说成没发出去。 */
export async function confirmSent(
  client: DwsClient,
  receipt: string,
  signal: AbortSignal,
): Promise<RemoteSendResult> {
  try {
    const body = await client.read(dws.sendStatus(receipt), { signal, priority: "interactive" });
    const message = isObject(body.messageRef) ? body.messageRef : {};
    const messageId = optionalText(message, "openMessageId");
    return messageId ? { state: "sent", messageId } : { state: "accepted", receipt };
  } catch (error) {
    if (signal.aborted) throw error;
    return { state: "accepted", receipt };
  }
}

function refused(detail: ConnectorSendRefusal): ConnectorError {
  return new ConnectorError("message-refused", { detail });
}
