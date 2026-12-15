import { useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { ReadError } from "../../../widgets/ReadError";
import { messages } from "../messages";
import type { useBoardData } from "./useBoardData";

/** Paging and empty artifact feedback belong to the list, independently of its timeline window. */
export function BoardFooter({
  data,
  query,
  agentLabel,
  showEmptyArtifacts,
}: {
  data: ReturnType<typeof useBoardData>;
  query: string;
  agentLabel: string;
  showEmptyArtifacts: boolean;
}) {
  const t = useMessages(messages);
  return (
    <div className="tree-foot">
      {showEmptyArtifacts && (
        <section className="tree-artifacts-empty">
          <h2>{t.artifacts}</h2>
          <div>
            <p>{t.noArtifacts}</p>
            <p>{t.noArtifactsHint}</p>
          </div>
        </section>
      )}
      {data.more.failed ? (
        <ReadError
          title={t.cannotReadEarlier}
          error={data.sessions.error}
          onRetry={() => data.sessions.refetch()}
        />
      ) : (
        data.more.remaining > 0 && (
          <Button onClick={data.more.load} disabled={data.more.reading}>
            {data.more.reading ? t.readingEarlier : t.showEarlier(data.more.remaining)}
          </Button>
        )
      )}
      {query === "" && data.total === 0 && agentLabel !== "" && (
        <p className="tree-note">{t.noneOfAgent(agentLabel)}</p>
      )}
    </div>
  );
}
