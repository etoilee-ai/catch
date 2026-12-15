import type { SyncStall, SyncState, WatchProblem } from "../../api";
import { useMessages, type Locale } from "../../lib/i18n";
import { Button } from "../../shared/Button";
import { useOpenPlace } from "../../shared/navigation";
import { useAgentName } from "../../widgets/agents";
import { messages } from "./messages";
import "./SyncStatus.css";
import { ProblemText } from "../../widgets/ProblemText";

type Messages = (typeof messages)[Locale];

function stage(stall: SyncStall, agent: string | null, t: Messages): string {
  switch (stall.stage) {
    case "open":
      return t.stageOpen;
    case "discover":
      return t.stageDiscover(agent);
    case "read":
      return t.stageRead(agent);
    case "index":
      return t.stageIndex;
    case "group":
      return t.stageGroup;
    case "documents":
      return t.stageDocuments;
    case "backup":
      return t.stageBackup;
    case "edits":
      return t.stageEdits;
  }
}

/**
 * The writer has been on one step for long, such as reading a file on a drive that stopped
 * answering. Catch cannot end that step, so the notice says where sync is stuck and for how long,
 * what the user can do, and that their changes wait for it.
 */
export function SyncStallNotice({ stall }: { stall: SyncStall }) {
  const t = useMessages(messages);
  const agentName = useAgentName();
  const agent = stall.agent === null ? null : agentName(stall.agent);
  return (
    <div className="sync-unread">
      <span className="sync-unread-dot" aria-hidden />
      <p className="sync sync-unread-text" role="alert">
        {t.stalled(stage(stall, agent, t), stall.minutes, stall.edits_waiting)}
      </p>
    </div>
  );
}

/**
 * Sync still works without watching; only new content takes until the next periodic check. The
 * engine's own words about why, and the directory it could not watch, stay under 技术详情.
 */
export function WatchStatus({ problem }: { problem: WatchProblem }) {
  const t = useMessages(messages);
  return (
    <div className="sync-notice" role="status">
      <ProblemText
        className="sync"
        detail={problem.code === "path" ? `${problem.path}\n${problem.detail}` : problem.detail}
      >
        {problem.code === "path" ? t.watchPathPaused : t.watchPaused}
      </ProblemText>
    </div>
  );
}

/**
 * Sources Catch could not read need the user's attention even though sync goes on. The notice only
 * says which agents and how many places; the places, their reasons and the retry are in settings.
 */
export function SyncUnreadNotice({ state }: { state: Extract<SyncState, { state: "synced_with_errors" }> }) {
  const t = useMessages(messages);
  const open = useOpenPlace();
  const agentName = useAgentName();
  const { agent, agents, count } = state.unread;
  return (
    <div className="sync-unread">
      <span className="sync-unread-dot" aria-hidden />
      <p className="sync sync-unread-text" role="alert">
        {t.unreadSummary(agents.map(agentName), count)}
      </p>
      {open && (
        <Button small onClick={() => open({ page: "settings", section: "sources", unreadableAgent: agent })}>
          {t.viewUnread}
        </Button>
      )}
    </div>
  );
}
