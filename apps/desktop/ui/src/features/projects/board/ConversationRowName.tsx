import type { Session } from "../../../api";
import { formatDuration } from "../../../lib/format";
import { useLocale, useMessages } from "../../../lib/i18n";
import { Highlighted } from "../../../shared/Highlighted";
import { messages } from "../messages";
import { GroupingMeta } from "./GroupingMeta";
import "./ConversationRowName.css";

/** Keep the recorded words primary; incomplete grouping gets a second line of its own. */
export function ConversationRowName({
  session,
  title,
  hits,
  highlights = [],
}: {
  session: Session;
  title: string | null;
  hits: number;
  highlights?: [number, number][];
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const duration =
    session.started_at === null || session.updated_at === null
      ? ""
      : ` · ${formatDuration(session.updated_at - session.started_at, locale)}`;
  const turns = t.turns(session.turn_count);
  return (
    <span className="conversation-row-label">
      <span className="conversation-row-heading">
        <span className="tree-conversation-name">
          <Highlighted text={title ?? t.noWords} ranges={highlights} />
        </span>
        <span className="tree-meta" title={turns + duration}>
          {turns}
          {duration && <span className="tree-duration">{duration}</span>}
        </span>
        {session.archived && <span className="tree-meta">{t.archived}</span>}
        {hits > 0 && <span className="tree-hits">{t.hits(hits)}</span>}
      </span>
      <GroupingMeta session={session} />
    </span>
  );
}
