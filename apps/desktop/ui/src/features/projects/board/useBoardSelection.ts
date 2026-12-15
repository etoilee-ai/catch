import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Opened } from "../../../shared/places";
import type { Selection } from "./ProjectTree";
import { sessionKey } from "./tree";
import type { useBoardData } from "./useBoardData";

export function useBoardSelection(
  list: RefObject<HTMLElement | null>,
  opened: Opened | undefined,
  data: ReturnType<typeof useBoardData>,
  unfiltered: boolean,
): Selection {
  const conversation = opened?.kind === "conversation" ? opened : null;
  const key = conversation && sessionKey({ agent: conversation.agent, session_id: conversation.sessionId });
  const found =
    key === null ? undefined : data.conversations.find((each) => sessionKey(each.session) === key);
  useSearchReveal(
    list,
    conversation?.revealInList ? conversation : null,
    unfiltered,
    found !== undefined,
    data,
  );
  if (opened?.kind === "artifact") return { kind: "artifact", path: opened.path };
  return key === null ? null : { kind: "conversation", key };
}

/** Follow a search navigation once. Refreshes must leave the reader's scroll position alone. */
function useSearchReveal(
  list: RefObject<HTMLElement | null>,
  target: Opened | null,
  unfiltered: boolean,
  found: boolean,
  data: ReturnType<typeof useBoardData>,
) {
  const handled = useRef<Opened | null>(null);
  useLayoutEffect(() => {
    if (!target || handled.current === target) return;
    if (!unfiltered) {
      handled.current = target;
      return;
    }
    if (data.reading || data.sessions.isFetching || data.sessions.isError) return;
    if (!found) {
      if (data.more.remaining === 0) handled.current = target;
      else if (!data.more.reading) data.more.extendToFind();
      return;
    }
    // Artifacts insert rows above the selection. Wait for them before measuring.
    if (data.readingArtifacts || data.artifacts.isFetching) return;
    const row = list.current?.querySelector<HTMLElement>(".tree-row[aria-current]");
    if (!row) return;
    const reveal = () => {
      if (!row.getClientRects().length) return false;
      row.scrollIntoView({ block: "center" });
      handled.current = target;
      return true;
    };
    // A narrow window shows only the transcript until the user switches to the list.
    if (reveal() || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (reveal()) observer.disconnect();
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [list, target, unfiltered, found, data]);
}
