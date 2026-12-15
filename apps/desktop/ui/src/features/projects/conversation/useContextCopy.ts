import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { useApi } from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { useCopyShortcut } from "../../../shared/keyboard";
import { useShownWait } from "../../../shared/pending";
import { useToast } from "../../../shared/Toast";
import { messages } from "./messages";

/**
 * Copying a conversation's context for another agent, from its menus or with ⌘C / Ctrl+C while
 * nothing is selected (PRD §7). Masking can miss a secret, so the note says how many were masked
 * and asks the user to check before pasting (ADR-0004 §4). `act` reports a failure in the pane.
 */
export function useContextCopy(
  agent: string,
  sessionId: string,
  act: (action: () => Promise<unknown>) => Promise<void>,
) {
  const api = useApi();
  const locale = useLocale();
  const t = useMessages(messages);
  const { toast, flash } = useToast();
  // The note shows in this pane. Once the pane is gone, say because the user opened another
  // conversation while the context was read, nothing is copied unnoted.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  // Reading a long conversation's context takes a while: the note says it runs, and another menu
  // pick or shortcut meanwhile waits for it rather than copying twice.
  const run = useMutation({
    mutationFn: () =>
      act(async () => {
        const context = await api.sessionContext(agent, sessionId, locale);
        if (!shown.current) return;
        await api.chatCopy(context.markdown);
        void api.track({ event: "context_copied", what: "conversation" });
        flash(t.copiedContext(context.masked));
      }),
  });
  const copy = () => run.isPending || run.mutate();
  useCopyShortcut(sessionId ? copy : null);
  const copying = run.isPending;
  // The note waits only while the copy runs: its result, a note or the pane's failure, replaces it.
  const waiting = useShownWait(copying) && copying;
  return { copy, note: { message: waiting ? t.copyingContext : toast, pending: waiting } };
}
