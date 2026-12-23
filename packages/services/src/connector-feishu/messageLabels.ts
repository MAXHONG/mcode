import { formatSheetDate } from "#src/connectors/driverKit.js";
import type { FeishuBrand } from "./endpoints.js";

/** 不是文字的消息写成什么。飞书的内容用中文，Lark 的用英文。 */
export interface MessageLabels {
  image: string;
  sticker: string;
  redPacket: string;
  divider: string;
  everyone: string;
  someone: string;
  file(name: string | null): string;
  folder(name: string | null): string;
  video(name: string | null): string;
  audio(seconds: number | null): string;
  chatCard(name: string | null): string;
  personCard(name: string | null): string;
  place(name: string | null): string;
  meeting(topic: string | null): string;
  event(title: string | null, start: number | null, end: number | null): string;
  task(title: string | null, due: number | null): string;
  poll(topic: string | null, options: readonly string[]): string;
  forwarded: string;
  /** 转发的内容太多，或者套了太多层，后面的没有列出。 */
  forwardedMore: string;
  /** 转发的内容读不到。 */
  forwardedUnreadable: string;
  line(name: string | null, text: string): string;
  unsupported(type: string): string;
  /** 平台上有这条消息，正文取不到。 */
  unreadable: string;
}

const zoneOfThisComputer = Intl.DateTimeFormat().resolvedOptions().timeZone;

function timeRange(start: number | null, end: number | null): string | null {
  const times = [start, end].flatMap((at) =>
    at === null ? [] : [formatSheetDate(at, zoneOfThisComputer)],
  );
  return times.length > 0 ? times.join(" - ") : null;
}

/** “[文件] 报销模板.xlsx”；没有后面那部分时只有方括号。 */
function tagged(tag: string, ...details: ReadonlyArray<string | null>): string {
  return [`[${tag}]`, ...details.filter(Boolean)].join(" ");
}

const LABELS: Record<FeishuBrand, MessageLabels> = {
  feishu: {
    image: "[图片]",
    sticker: "[表情]",
    redPacket: "[红包]",
    divider: "——",
    everyone: "所有人",
    someone: "（未知人员）",
    file: (name) => tagged("文件", name),
    folder: (name) => tagged("文件夹", name),
    video: (name) => tagged("视频", name),
    audio: (seconds) => (seconds === null ? "[语音]" : `[语音 ${seconds} 秒]`),
    chatCard: (name) => tagged("群名片", name),
    personCard: (name) => tagged("个人名片", name),
    place: (name) => tagged("位置", name),
    meeting: (topic) => tagged("会议", topic),
    event: (title, start, end) => tagged("日程", title, timeRange(start, end)),
    task: (title, due) => {
      const until = timeRange(due, null);
      return tagged("任务", title) + (until ? `（截止 ${until}）` : "");
    },
    poll: (topic, options) =>
      tagged("投票", topic) + (options.length > 0 ? `（${options.join(" / ")}）` : ""),
    forwarded: "[合并转发]",
    forwardedMore: "（后面的内容没有列出，请在飞书查看）",
    forwardedUnreadable: "（转发的内容读不到，请在飞书查看）",
    line: (name, text) => `${name ?? "未知人员"}：${text}`,
    unsupported: (type) => `[${type}] 此类消息请在飞书查看`,
    unreadable: "[读不到内容] 这条消息请在飞书查看",
  },
  lark: {
    image: "[Image]",
    sticker: "[Sticker]",
    redPacket: "[Red packet]",
    divider: "——",
    everyone: "everyone",
    someone: "(unknown)",
    file: (name) => tagged("File", name),
    folder: (name) => tagged("Folder", name),
    video: (name) => tagged("Video", name),
    audio: (seconds) => (seconds === null ? "[Voice]" : `[Voice ${seconds}s]`),
    chatCard: (name) => tagged("Group card", name),
    personCard: (name) => tagged("Contact card", name),
    place: (name) => tagged("Location", name),
    meeting: (topic) => tagged("Meeting", topic),
    event: (title, start, end) => tagged("Event", title, timeRange(start, end)),
    task: (title, due) => {
      const until = timeRange(due, null);
      return tagged("Task", title, until && `(due ${until})`);
    },
    poll: (topic, options) =>
      tagged("Poll", topic, options.length > 0 ? `(${options.join(" / ")})` : null),
    forwarded: "[Forwarded messages]",
    forwardedMore: "(More messages are not shown here. Open them in Lark.)",
    forwardedUnreadable: "(The forwarded messages cannot be read. Open them in Lark.)",
    line: (name, text) => `${name ?? "Unknown"}: ${text}`,
    unsupported: (type) => `[${type}] Open this message in Lark`,
    unreadable: "[Cannot be read] Open this message in Lark",
  },
};

export function messageLabels(brand: FeishuBrand): MessageLabels {
  return LABELS[brand];
}
