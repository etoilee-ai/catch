import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useApi } from "../../api";
import { useMessages } from "../../lib/i18n";
import { archivedCountQuery } from "../../queries/sessions";
import { ConversationList } from "../../widgets/ConversationList";
import { EmptyState, SkeletonRows } from "../../shared/states";
import { FirstRun } from "../../widgets/FirstRun";
import { messages } from "./messages";
import { ReadError } from "../../widgets/ReadError";

/**
 * The page when a finished read left no project to show and none is hidden. Projects leave out
 * conversations archived in their agent, so before saying nothing was found it asks whether
 * archived ones exist; those are then named and shown on request, as the project page does.
 */
export function NoConversations() {
  const api = useApi();
  const t = useMessages(messages);
  const [shown, setShown] = useState(false);
  // With no project shown and none hidden, every conversation counted here is an archived one.
  const archived = useQuery(archivedCountQuery(api, null, null));
  if (archived.isPending) {
    return <SkeletonRows count={6} label={t.readingSessions} />;
  }
  if (archived.data === undefined) {
    return (
      <ReadError
        title={t.cannotReadConversations}
        error={archived.error}
        onRetry={() => archived.refetch()}
      />
    );
  }
  if (archived.data.total === 0) {
    return <FirstRun phase="empty" />;
  }
  return (
    <>
      <EmptyState title={t.everyConversationArchived}>
        {t.everyConversationArchivedHint(archived.data.total)}
      </EmptyState>
      <div className="conversation-filters">
        <label className="filter-toggle">
          <input type="checkbox" checked={shown} onChange={(event) => setShown(event.target.checked)} />
          {t.showArchived}
        </label>
      </div>
      {shown && (
        <ConversationList projectId={null} agent={null} archived cannotRead={t.cannotReadConversations} />
      )}
    </>
  );
}
