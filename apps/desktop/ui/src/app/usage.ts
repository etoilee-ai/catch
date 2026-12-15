import { useEffect } from "react";

import { useApi } from "../api";
import { useLocale } from "../lib/i18n";
import type { Place } from "../shared/places";
import type { PageId } from "./pages";

/** Reports carry the language the user reads Catch in (docs/TELEMETRY.md). */
export function useUiLanguageReport() {
  const api = useApi();
  const locale = useLocale();
  useEffect(() => void api.reportUiLanguage(locale), [api, locale]);
}

/** `open`, which also records `conversation_opened` when it shows a conversation `place` did not. */
export function useCountedOpen(place: Place | null, from: PageId, open: (target: Place) => void) {
  const api = useApi();
  return (target: Place) => {
    const opened = newlyOpenedConversation(place, target);
    if (opened !== null) void api.track({ event: "conversation_opened", agent: opened.agent, from });
    open(target);
  };
}

/**
 * The conversation `next` shows that `before` did not, as usage reports it; `null` when it shows
 * none or the same one, such as when a hand-off's connection learns its session.
 */
export function newlyOpenedConversation(before: Place | null, next: Place): { agent: string } | null {
  const opened = next.page === "projects" ? next.open : undefined;
  // A hand-off opens as a live connection before it has a session; anything else needs one.
  if (opened?.kind !== "conversation" || (opened.sessionId === "" && opened.runtimeId === undefined))
    return null;
  const shown = before?.page === "projects" ? before.open : undefined;
  if (shown?.kind !== "conversation") return { agent: opened.agent };
  // A live connection keeps its runtime while it learns its session: still the same conversation.
  const sameConnection = opened.runtimeId !== undefined && shown.runtimeId === opened.runtimeId;
  const sameSession = shown.agent === opened.agent && shown.sessionId === opened.sessionId;
  return sameConnection || sameSession ? null : { agent: opened.agent };
}
