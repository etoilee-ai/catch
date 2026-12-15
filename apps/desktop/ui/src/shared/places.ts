/** What the projects page shows in its right pane instead of the timeline. */
export type Opened =
  | {
      kind: "conversation";
      agent: string;
      sessionId: string;
      /** Reveal the row even when the search hit is outside the loaded list. */
      revealInList?: boolean;
      /** A connection the user opened, which a hand-off to another agent has before it has a session. */
      runtimeId?: string;
      /** The recorded message or file that sent the user to this conversation. */
      source?: ConversationSource;
    }
  | { kind: "artifact"; path: string };

export type SettingsSection = "general" | "sources" | "commandLine" | "data";

export interface PromptSource {
  recordId: string;
  text: string;
  /** The child identity verified by the recorded-history reader. */
  branch?: { id: string; label?: string; record_prefix: string };
}

export type ConversationSource =
  | ({ kind: "prompt" } & PromptSource)
  | { kind: "artifact"; path: string; recordId?: string };

export function searchPromptSource(
  source?: { record_id: string; text: string; branch?: PromptSource["branch"] } | null,
): ConversationSource | undefined {
  return source
    ? { kind: "prompt", recordId: source.record_id, text: source.text, branch: source.branch }
    : undefined;
}

/**
 * A place one page sends the user to on another, such as a search result's conversation. Which page
 * is open stays state of src/app; a page only names where to go.
 */
export type Place =
  | {
      page: "projects";
      /** The project to show; `""` for unclassified conversations, `null` for every project. */
      projectId: string | null;
      /**
       * Chosen from the project list itself (the rail, the page's project filter), so it is there as
       * far as the shown list knows. A project another page names, such as a search result's, may be
       * newer or older than that list, so the page checks it against a fresh read.
       */
      fromList?: boolean;
      /** A conversation or artifact to show beside the list. */
      open?: Opened;
    }
  | {
      page: "settings";
      section: SettingsSection;
      /** The agent whose unreadable records show open, for a notice that sent the user to them. */
      unreadableAgent?: string;
    }
  | { page: "prompts" };

/** The place of one conversation, shown in its project. */
export function conversationPlace(
  session: { agent: string; session_id: string; project_id: string },
  source?: ConversationSource,
  options?: { revealInList: boolean },
): Place {
  return {
    page: "projects",
    projectId: session.project_id,
    open: { kind: "conversation", agent: session.agent, sessionId: session.session_id, source, ...options },
  };
}
