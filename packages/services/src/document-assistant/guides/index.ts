import { ASSISTANT_LIMITS, type AssistantGuide, type EditableKind } from "@mcode/shared";
import { DINGTALK_GUIDES } from "./dingtalk.js";
import { FEISHU_GUIDES } from "./feishu.js";

const DAY_MS = 24 * 60 * 60_000;

/**
 * 接口做不到时教用户怎么点。随产品发布，不在运行时去抓网页。
 * 步骤用自己的话写，不超过 4 步；按钮名称照官方说明页，英文里也写中文按钮名：用户看到的界面可能是中文。
 * 改了步骤或重新核对过页面，要更新 checkedOn，并运行 pnpm guides:check --update。
 */
export const GUIDES: readonly AssistantGuide[] = [...DINGTALK_GUIDES, ...FEISHU_GUIDES];

/** 太久没有核对的不给步骤，只留官方说明的链接。 */
export function findGuide(id: string, now: number): AssistantGuide | null {
  const guide = GUIDES.find((entry) => entry.id === id);
  if (!guide) return null;
  const fresh = now - Date.parse(guide.checkedOn) <= ASSISTANT_LIMITS.guideDays * DAY_MS;
  return fresh ? guide : { ...guide, steps: [] };
}

/** 模型只在这几条里选。 */
export function guidesFor(
  documents: ReadonlyArray<{ connector: string | null; kind: EditableKind }>,
): AssistantGuide[] {
  return GUIDES.filter((guide) =>
    documents.some(
      ({ connector, kind }) => connector === guide.connector && guide.kinds.includes(kind),
    ),
  );
}
