import type { MessageLabels } from "./messageLabels.js";
import type { MessageRecord } from "./messageRecord.js";

/** 转发里还可以再套转发。太多、太深时后面的不列出，并写明。 */
const MAX_LINES = 100;
const MAX_DEPTH = 3;

/** 把合并转发里的每一条写成“姓名：正文”。 */
export function forwardedText(
  root: MessageRecord,
  items: readonly MessageRecord[],
  labels: MessageLabels,
  render: (record: MessageRecord) => { name: string | null; text: string },
): string {
  const children = Map.groupBy(
    items.filter((item) => item.id !== root.id),
    (item) => item.containerId,
  );
  const lines: string[] = [];
  let complete = true;
  const add = (parentId: string, depth: number) => {
    const inside = (children.get(parentId) ?? []).toSorted((a, b) => a.sentAt - b.sentAt);
    for (const item of inside) {
      if (lines.length === MAX_LINES || depth > MAX_DEPTH) {
        complete = false;
        return;
      }
      const { name, text } = render(item);
      lines.push(`${"  ".repeat(depth - 1)}${labels.line(name, text)}`);
      if (item.type === "merge_forward") add(item.id, depth + 1);
    }
  };
  add(root.id, 1);
  if (!complete) lines.push(labels.forwardedMore);
  return [labels.forwarded, ...lines].join("\n");
}
