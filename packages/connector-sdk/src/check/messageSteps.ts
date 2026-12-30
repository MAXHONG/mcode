import type { ConnectorManifestCapabilities } from "../contract.js";
import { checkUndeclared, callDeclared } from "./declared.js";
import { t } from "./language.js";
import { readAllPages } from "./paging.js";
import { CALL_MS, type ConnectorProgram } from "./program.js";
import { CheckFailure, type Report, requireNoIssues } from "./report.js";
import { findIssues } from "./shape.js";
import { conversationPageShape, messageListShape, messagePageShape } from "./wireShapes.js";

const DAY_MS = 24 * 60 * 60_000;
/** 看它订阅之后是不是一直等着。 */
const WATCH_MS = 3_000;
const DECLARATION = "capabilities.messages";

/** 只读不发：发送会真的发出去，要在 Mcode 里由本人确认。 */
export async function checkMessages(
  program: ConnectorProgram,
  report: Report,
  { receive, send }: NonNullable<ConnectorManifestCapabilities["messages"]>,
): Promise<void> {
  const conversations = await report.step("messages/listConversations", async (notes) => {
    const { pages, count } = await readAllPages(
      "messages/listConversations",
      conversationPageShape,
      (cursor) => callDeclared(program, DECLARATION, "messages/listConversations", { cursor }),
    );
    notes.result(t(`${count} 个会话`, `${count} conversations`));
    return pages.flatMap((page) => page.items as Array<{ id: string }>);
  });

  await report.step("messages/poll", async (notes) => {
    const to = Date.now();
    const range = { from: to - DAY_MS, to };
    const { pages, count } = await readAllPages("messages/poll", messagePageShape, (cursor) =>
      callDeclared(program, DECLARATION, "messages/poll", { ...range, cursor }),
    );
    const outside = pages
      .flatMap((page) => page.items as Array<{ sentAt: number }>)
      .filter(({ sentAt }) => sentAt < range.from || sentAt >= range.to).length;
    const gaps = pages.reduce((sum, page) => sum + page.gaps.length, 0);
    notes.result(
      t(
        `最近一天 ${count} 条，${gaps} 个会话读不到`,
        `${count} in the last day, ${gaps} conversations not readable`,
      ),
    );
    if (outside > 0)
      notes.warn(
        t(`${outside} 条不在要求的时间段里`, `${outside} are outside the requested range`),
      );
  });

  if (receive === "push") await checkWatch(program, report);
  else await checkUndeclared(program, report, "messages/watch", {}, 'messages.receive: "push"');

  const [conversation] = conversations ?? [];
  if (conversation) await checkHistory(program, report, conversation);
  report.line(
    send
      ? t(
          "    没有试 messages/send：它会真的发出消息。请在 Mcode 里自己发一条确认。",
          "    messages/send was not tried: it really sends. Send one yourself in Mcode to confirm.",
        )
      : t(
          "    清单里的 messages.send 是 null，Mcode 不会用这个连接器发消息。",
          "    messages.send is null in plugin.json, so Mcode never sends with this connector.",
        ),
  );
}

async function checkHistory(
  program: ConnectorProgram,
  report: Report,
  conversation: { id: string },
): Promise<void> {
  await report.step("messages/history", async (notes) => {
    const result = await callDeclared(program, DECLARATION, "messages/history", {
      conversationId: conversation.id,
      threadId: null,
      before: Date.now(),
      limit: 20,
    });
    requireNoIssues(findIssues(messageListShape, result, "messages/history"));
    notes.result(t(`${result.items.length} 条`, `${result.items.length} messages`));
  });
}

async function checkWatch(program: ConnectorProgram, report: Report): Promise<void> {
  await report.step("messages/watch", async (notes) => {
    const enough = AbortSignal.timeout(WATCH_MS);
    const ended = await callDeclared(
      program,
      'messages.receive: "push"',
      "messages/watch",
      {},
      CALL_MS,
      enough,
    ).then(
      () => true,
      (error: unknown) => {
        if (enough.aborted) return false;
        throw error;
      },
    );
    if (ended)
      throw new CheckFailure([
        t(
          "要一直运行到 signal 中止，提前结束等于不再提醒",
          "must keep running until the signal aborts; ending early means no more reminders",
        ),
      ]);
    notes.result(t("订阅着，直到取消", "stays subscribed until cancelled"));
  });
}
