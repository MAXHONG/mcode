/**
 * 无障碍树增量 Diff 渲染器：
 * 当模型已经看过同一 (app, window) 的上一棵树且未传 disable_diffing 时，
 * 只输出新增 (+)、移除 (-)、属性变化 (~) 的节点，大幅降低上下文 Token 消耗。
 */

function formatSingleElement(el) {
  const indent = "  ".repeat(Math.min(Number(el.depth ?? 0), 8));
  const parts = [`${indent}[${el.index}] ${el.kind ?? "element"}`];
  if (el.title) parts.push(JSON.stringify(String(el.title).slice(0, 140)));
  if (el.value) parts.push(`value=${JSON.stringify(String(el.value).slice(0, 160))}`);
  if (!el.title && el.description) parts.push(`desc=${JSON.stringify(String(el.description).slice(0, 120))}`);
  if (el.focused) parts.push("focused");
  if (el.enabled === false) parts.push("disabled");
  if (Array.isArray(el.actions) && el.actions.length > 0) {
    parts.push(`actions=[${el.actions.join(",")}]`);
  }
  if (el.bounds) {
    parts.push(`@${el.bounds.x},${el.bounds.y},${el.bounds.width},${el.bounds.height}`);
  }
  return parts.join(" ");
}

function elementSignature(el) {
  return JSON.stringify([
    el.kind ?? "",
    el.title ?? null,
    el.value ?? null,
    el.description ?? null,
    Boolean(el.focused),
    el.enabled !== false,
    Array.isArray(el.actions) ? el.actions : [],
  ]);
}

/**
 * 对比 prev 与 next 元素表，返回 `{ mode: "full" | "delta", text, baseStateId? }`。
 */
export function renderTreeOrDelta({
  fullTreeText,
  previousSnapshot,
  currentElements,
  currentWindow,
  disableDiffing,
}) {
  if (
    disableDiffing === true ||
    !previousSnapshot ||
    !Array.isArray(previousSnapshot.elements) ||
    !Array.isArray(currentElements)
  ) {
    return { mode: "full", text: fullTreeText };
  }

  // 窗口切换时始终返回完整树，防止模型在错窗口上误用旧索引
  if (
    previousSnapshot.window?.window_id !== currentWindow?.window_id ||
    previousSnapshot.window?.title !== currentWindow?.title
  ) {
    return { mode: "full", text: fullTreeText };
  }

  const prevByIndex = new Map(previousSnapshot.elements.map((el) => [el.index, el]));
  const currByIndex = new Map(currentElements.map((el) => [el.index, el]));

  const diffLines = [];
  for (const [idx, prevEl] of prevByIndex) {
    const currEl = currByIndex.get(idx);
    if (!currEl) {
      diffLines.push(`- ${formatSingleElement(prevEl)}`);
    } else if (elementSignature(prevEl) !== elementSignature(currEl)) {
      diffLines.push(`~ ${formatSingleElement(currEl)}`);
    }
  }
  for (const [idx, currEl] of currByIndex) {
    if (!prevByIndex.has(idx)) {
      diffLines.push(`+ ${formatSingleElement(currEl)}`);
    }
  }

  if (diffLines.length === 0) {
    return {
      mode: "delta",
      baseStateId: previousSnapshot.stateId,
      text: `[delta from ${previousSnapshot.stateId}: no element changes; previous indices remain valid]`,
    };
  }

  // 若变更超过 65% 节点，直接返回全量树更清晰、更省 Token
  if (currentElements.length > 0 && diffLines.length > currentElements.length * 0.65) {
    return { mode: "full", text: fullTreeText };
  }

  const header = `[delta from ${previousSnapshot.stateId}: ${diffLines.length} change(s); omitted indices unchanged]`;
  return {
    mode: "delta",
    baseStateId: previousSnapshot.stateId,
    text: `${header}\n${diffLines.join("\n")}`,
  };
}
