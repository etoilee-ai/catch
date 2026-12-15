/** Reserved group/filter id, matching catch-domain::PENDING_PROJECT_ID. Never a filesystem path. */
export const pendingProjectId = "?";

/** Unclassified and pending conversations remain browsable without inflating project totals. */
export function isConfirmedProject(project: { id: string }): boolean {
  return project.id !== "" && project.id !== pendingProjectId;
}
