import { pendingProjectId, type Session } from "../../../api";
import { useGroupingReason } from "../../../shared/groupingIssue";

/** A failure reason accompanies the recorded directory, without guessing a repository identity. */
export function GroupingMeta({ session }: { session: Session }) {
  const reason = useGroupingReason();
  if (session.project_id !== pendingProjectId || session.grouping_issue == null) return null;
  return (
    <span
      className="conversation-row-grouping"
      title={`${session.cwd ?? ""} · ${session.grouping_issue.path}`}
    >
      {session.cwd?.split(/[/\\]/u).slice(-2).join("/")} · {reason(session.grouping_issue.reason)}
    </span>
  );
}
