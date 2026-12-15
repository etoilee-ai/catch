import { useContext, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { markdownLibraryQuery } from "../queries/app";
import { LibraryReadButton } from "../shared/LibraryReadButton";
import { usePendingAction } from "../shared/pending";
import { BrowseLibrary, libraryProject, type LibraryOrigin, type LibrarySource } from "./library-navigation";
import { useReadView } from "./ReadView";
import "./LibraryEntry.css";

const messages = defineMessages(
  { failed: "读不到 Markdown 会话库的位置" },
  { failed: "Couldn't read the Markdown library location" },
);
type Conversation = { agent: string; sessionId: string };

export function useLibraryEntry(source: LibrarySource, conversation?: Conversation) {
  const api = useApi();
  const browse = useContext(BrowseLibrary);
  const t = useMessages(messages);
  const view = useReadView(useQuery(markdownLibraryQuery(api)), { title: t.failed, reading: null });
  const root = view.ready ? view.data : null;
  const project = libraryProject(source);
  const kind = source.kind;
  const label = source.kind === "project" ? source.label : undefined;
  const agent = conversation?.agent;
  const sessionId = conversation?.sessionId;
  const current = useRef<object | null>(null);
  useEffect(() => {
    current.current = { kind, project, label, root, agent, sessionId };
    return () => {
      current.current = null;
    };
  }, [kind, project, label, root, agent, sessionId]);
  const locate = usePendingAction(async () => {
    const request = current.current;
    if (!root || !request) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const origin: LibraryOrigin = { ...source, root };
    if (agent !== undefined && sessionId !== undefined) {
      try {
        const [owner, relative] = await api.libraryConversation(agent, sessionId);
        origin.selection =
          project === null || owner === project
            ? { kind: "file", relative }
            : { kind: "unavailable", error: undefined };
      } catch (error) {
        origin.selection = { kind: "unavailable", error };
      }
    }
    if (current.current === request) browse(origin, trigger);
  });
  return {
    entry: root ? (
      <LibraryReadButton scope={kind} pending={locate.pending} onClick={locate.start} />
    ) : undefined,
    feedback: view.ready ? null : view.shown,
  };
}

export function LibraryEntry({
  source,
  conversation,
  standalone = false,
}: {
  source: LibrarySource;
  conversation?: Conversation;
  standalone?: boolean;
}) {
  const { entry, feedback } = useLibraryEntry(source, conversation);
  if (!entry && !feedback) return null;
  const content = (
    <>
      {entry}
      {feedback}
    </>
  );
  return standalone ? <div className="library-entry-row">{content}</div> : content;
}
