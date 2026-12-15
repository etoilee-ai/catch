import { ExportedMessageRepository } from "@assistant-ui/react";
import { useMemo } from "react";
import type { ChatEntry } from "../../../api";

/** The composer only needs the latest user id to acknowledge sends; Transcript owns the history. */
export function useComposerHistory(entries: ChatEntry[]) {
  let userId: string | undefined;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.kind === "user") {
      userId = entry.id;
      break;
    }
  }
  return useMemo(
    () => ExportedMessageRepository.fromArray(userId ? [{ id: userId, role: "user", content: [] }] : []),
    [userId],
  );
}
