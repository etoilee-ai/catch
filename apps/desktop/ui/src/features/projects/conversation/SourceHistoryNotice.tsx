import { useMemo } from "react";
import type { Artifact, ChatEntry } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import type { ConversationSource } from "../../../shared/places";
import { messages } from "./messages";
import { artifactEntryId } from "./transcriptRows";

export function useSourceEntryId(entries: ChatEntry[], artifacts: Artifact[], source?: ConversationSource) {
  return useMemo(() => {
    if (!source) return undefined;
    if (source.kind === "artifact" && source.recordId) {
      const prefix = `${source.recordId}/`;
      const matches = entries.filter(
        (entry) =>
          (entry.id === source.recordId ||
            entry.id.startsWith(prefix) ||
            entry.source_aliases?.some((id) => id === source.recordId || id.startsWith(prefix))) &&
          entry.paths.includes(source.path),
      );
      // A write record can also carry a notice; the tool owns the actual change and its details.
      const tools = matches.filter((entry) => entry.kind === "tool");
      const candidates = tools.length > 0 ? tools : matches;
      return candidates.length === 1 ? candidates[0]?.id : undefined;
    }
    if (source.kind === "artifact") {
      const artifact = artifacts.find((each) => each.path === source.path);
      return artifact && artifactEntryId(entries, artifact);
    }
    // The location distinguishes identical prompts; the text guards against a changed record.
    const prefix = `${source.recordId}/`;
    const matches = entries.filter(
      (entry) =>
        entry.kind === "user" &&
        (entry.id.startsWith(prefix) || entry.source_aliases?.some((id) => id.startsWith(prefix))) &&
        entry.text === source.text,
    );
    return matches.length === 1 ? matches[0]?.id : undefined;
  }, [entries, artifacts, source]);
}

export function SourceHistoryNotice({
  source,
  locate,
  missing,
  showLive,
}: {
  source: ConversationSource;
  locate: boolean;
  missing: boolean;
  showLive?: () => void;
}) {
  const t = useMessages(messages);
  return (
    <>
      {locate && missing && (
        <p role="status">{source.kind === "prompt" ? t.promptSourceMissing : t.artifactSourceMissing}</p>
      )}
      {showLive && (
        <Button small variant="ghost" onClick={showLive}>
          {t.showLiveConversation}
        </Button>
      )}
    </>
  );
}

/** A selected historical write highlights its tool, rather than the latest-version artifact card. */
export function sourceArtifactPath(source?: ConversationSource): string | undefined {
  return source?.kind === "artifact" && !source.recordId ? source.path : undefined;
}
