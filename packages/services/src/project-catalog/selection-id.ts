/** 选择项只按 Host/项目隔离，不承担 workspace 身份或路径语义。 */
export function projectSelectionId(project: { hostId: string; id: string }): string {
  return JSON.stringify([project.hostId, project.id]);
}

/** 持库身份变更时改写选择项里的 Host；不是选择项或 Host 不在旧身份中时原样返回。 */
export function adoptProjectSelectionHost(
  selectionId: string,
  formerHostIds: ReadonlySet<string>,
  hostId: string,
): string {
  if (!selectionId.startsWith("[")) return selectionId;
  let parsed: unknown;
  try {
    parsed = JSON.parse(selectionId);
  } catch {
    return selectionId;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return selectionId;
  const [currentHostId, id] = parsed as unknown[];
  return typeof currentHostId === "string" &&
    typeof id === "string" &&
    formerHostIds.has(currentHostId)
    ? projectSelectionId({ hostId, id })
    : selectionId;
}
