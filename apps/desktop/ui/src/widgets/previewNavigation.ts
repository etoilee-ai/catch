import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { Artifact, ArtifactWrite } from "../api";
import { conversationPlace, type Place } from "../shared/places";
export function useConversationNavigation(
  listRef: RefObject<HTMLDivElement | null>,
  searchInputRef: RefObject<HTMLInputElement | null>,
  open: (place: Place) => void,
) {
  const savedScroll = useRef(0);
  const returnFocus = useRef<HTMLElement | null>(null);
  const restoredFocus = useRef<HTMLElement | null>(null);
  const attachList = useCallback(
    (element: HTMLDivElement | null) => {
      listRef.current = element;
      if (!element) return;
      // Activity reattaches the list when returning from a conversation or Settings.
      element.scrollTop = savedScroll.current;
      return () => {
        savedScroll.current = element.scrollTop;
      };
    },
    [listRef],
  );
  useLayoutEffect(() => {
    // Restore focus after the preview's own heading focus has run on reactivation.
    const target = returnFocus.current;
    const removed = restoredFocus.current !== null && !restoredFocus.current.isConnected;
    if (target === null && !removed) return;
    returnFocus.current = null;
    // A refreshed list can remove the trigger after returning; preserve any new focus the user chose.
    if (target !== null || document.activeElement === document.body) {
      const next = target?.isConnected ? target : searchInputRef.current;
      next?.focus({ preventScroll: true });
      restoredFocus.current = next;
    } else {
      restoredFocus.current = null;
    }
  });
  const openConversation = (
    artifact: Pick<Artifact, "path" | "agent" | "session_id" | "project_id"> | ArtifactWrite,
    trigger: HTMLButtonElement,
  ) => {
    returnFocus.current = trigger;
    open(
      conversationPlace(artifact, {
        kind: "artifact",
        path: artifact.path,
        recordId: "record_id" in artifact ? artifact.record_id : undefined,
      }),
    );
  };
  return { attachList, openConversation };
}

export function usePreviewFocus(
  previewOpen: boolean,
  openedFromRef: RefObject<{ trigger: HTMLButtonElement; scrollTop: number } | null>,
  listRef: RefObject<HTMLDivElement | null>,
  searchInputRef: RefObject<HTMLInputElement | null>,
) {
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    // Activity reactivates effects; only a preview transition should move the list.
    if (wasOpen.current === previewOpen) return;
    wasOpen.current = previewOpen;
    const origin = openedFromRef.current;
    if (origin === null) return;
    if (previewOpen) {
      origin.trigger.scrollIntoView?.({ block: "nearest" });
    } else {
      openedFromRef.current = null;
      if (listRef.current !== null) listRef.current.scrollTop = origin.scrollTop;
      const target = origin.trigger.isConnected ? origin.trigger : searchInputRef.current;
      target?.focus({ preventScroll: true });
    }
  }, [previewOpen, openedFromRef, listRef, searchInputRef]);
}
