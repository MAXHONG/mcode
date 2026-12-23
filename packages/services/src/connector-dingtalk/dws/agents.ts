import { ConnectorError } from "@mcode/shared";
import type {
  ConnectorAgents,
  RemoteAgent,
  RemoteReply,
  RemoteSendResult,
} from "../../connectors/messages.js";
import { type JsonObject, optionalText, requireId, requireList, requireObject } from "../shape.js";
import { parseBeijingTime } from "./beijingTime.js";
import { type DwsClient, resultOf } from "./client.js";
import { dws } from "./commands.js";
import { bodyText, isEncrypted, senderIds } from "./messageShape.js";
import { completeList } from "./polling.js";
import { sendText } from "./sending.js";

type Progress = RemoteReply["progress"];

/** 流式卡片的进度，平台可能给数字，也可能给英文。 */
const PROGRESS: Readonly<Record<string, Progress>> = {
  "1": "running",
  processing: "running",
  "2": "running",
  inputting: "running",
  typing: "running",
  "3": "finished",
  finish: "finished",
  finished: "finished",
  "4": "running",
  executing: "running",
  "5": "failed",
  error: "failed",
  "6": "aborted",
  aborted: "aborted",
  "7": "timed-out",
  timeout: "timed-out",
  "8": "needs-confirm",
  confirming: "needs-confirm",
  "9": "running",
  confirmed: "running",
};

/** 不给结束时间时 dws 用这台电脑的现在，电脑的钟慢了会漏掉刚到的回复；多给一天，和收件箱放宽的一样。 */
const CLOCK_ERROR_MS = 24 * 60 * 60_000;

/** 向机器人提问就是以本人名义给它发单聊，再读它在这个单聊里的回复。 */
export function createAgents(
  client: DwsClient,
  delay: (ms: number, signal: AbortSignal) => Promise<void>,
): ConnectorAgents {
  return {
    /** 每次 20 个；还有更多时让用户换更准确的名字，不翻页。 */
    async search(query, signal) {
      const keyword = query.trim();
      if (!keyword) return { items: [], more: false };
      const body = await client.read(dws.findBots(keyword), { signal, priority: "interactive" });
      const result = resultOf(body);
      return {
        items: requireList(result, "bots").map(requireObject).map(toAgent),
        more: result.hasMore === true,
      };
    },
    ask: ({ agentId, text, idempotencyKey }, signal): Promise<RemoteSendResult> =>
      sendText(
        client,
        { to: { personId: agentId }, replyTo: null },
        { text, key: idempotencyKey },
        signal,
        delay,
      ),
    async replies({ agentId, after }, signal) {
      const body = await client.read(
        dws.readDirect(agentId, after, client.now() + CLOCK_ERROR_MS),
        {
          signal,
          priority: "interactive",
        },
      );
      // 只比较编号：名字可以重复，本人的提问也在这个单聊里。
      return completeList(body, "messages")
        .map(requireObject)
        .filter((raw) => senderIds(raw).includes(agentId))
        .map(toReply);
    },
  };
}

function toAgent(raw: JsonObject): RemoteAgent {
  return {
    id: requireId(raw, "botOpenDingTalkId"),
    name: requireId(raw, "name"),
    code: optionalText(raw, "robotCode"),
  };
}

function toReply(raw: JsonObject): RemoteReply {
  const id = optionalText(raw, "openMessageId") ?? optionalText(raw, "messageId");
  if (!id) throw new ConnectorError("platform-changed");
  const text = readableText(raw);
  const status = raw.flowStatus;
  return {
    id,
    sentAt: parseBeijingTime(raw.createTime),
    text,
    readable: text !== "",
    progress:
      typeof status === "number" || typeof status === "string"
        ? (PROGRESS[String(status).trim().toLowerCase()] ?? null)
        : null,
  };
}

/** 有的卡片只读得到“互动卡片”几个字，图片、文件和加密消息也没有正文；要让用户到钉钉里看。 */
function readableText(raw: JsonObject): string {
  if (isEncrypted(raw)) return "";
  const text = bodyText(raw);
  return /^\[?(?:互动卡片|卡片|卡片消息|图片|语音|视频|文件)(?:消息)?\]?$/u.test(text) ? "" : text;
}
