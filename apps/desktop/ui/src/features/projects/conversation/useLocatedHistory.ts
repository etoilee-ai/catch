import { useState } from "react";
import type { ConversationSource } from "../../../shared/places";
import type { ConversationBranch } from "./ConversationContext";
import { useChatHistory } from "./updates";

/** Follow a recorded input into its linked child once; subsequent navigation belongs to the reader. */
export function useLocatedHistory(
  agent: string,
  sessionId: string,
  enabled: boolean,
  source?: ConversationSource,
) {
  const sourceBranch = source?.kind === "prompt" ? source.branch : undefined;
  const [selection, setSelection] = useState<{
    source?: ConversationSource;
    branch?: ConversationBranch;
    locate: boolean;
    revision: number;
  }>({ source, branch: sourceBranch, locate: true, revision: 0 });
  const current =
    selection.source === source
      ? selection
      : { source, locate: true, branch: sourceBranch, revision: selection.revision + 1 };
  if (selection !== current) setSelection(current);
  const history = useChatHistory(agent, sessionId, current.branch?.id, enabled);
  if (source?.kind === "artifact" && source.recordId && current.locate && !current.branch) {
    const linked = history.data?.branches?.find((candidate) =>
      source.recordId!.startsWith(candidate.record_prefix),
    );
    if (linked) setSelection({ ...current, branch: linked });
  }
  return {
    history,
    branch: current.branch,
    locate: current.locate,
    revision: current.revision,
    selectBranch: (branch?: ConversationBranch) => setSelection({ ...current, branch, locate: false }),
  };
}
