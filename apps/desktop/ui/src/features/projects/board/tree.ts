import { pendingProjectId } from "../../../api";
import type {
  ActiveSpan,
  Artifact,
  ConversationMatches,
  Project,
  Session,
  SessionActivity,
} from "../../../api";

/** One conversation as the tree shows it: what it wrote, when it was active, where a search hit it. */
export interface Conversation {
  session: Session;
  artifacts: Artifact[];
  spans: ActiveSpan[];
  /** How many recorded inputs the search found; a title match never adds to this count. */
  hits: number;
  source?: ConversationMatches["source"];
  preview?: ConversationMatches["preview"];
  titleHighlights?: [number, number][];
}

export type Row =
  | {
      kind: "project";
      key: string;
      project: Heading;
      conversations: number;
      artifacts: number;
      last: number | null;
      closed: boolean;
    }
  | { kind: "conversation"; key: string; conversation: Conversation }
  | {
      kind: "artifact";
      key: string;
      conversation: Conversation;
      artifact: Artifact;
      color: string | null;
      /** The last line under its conversation, where the branch ends. */
      end: boolean;
    }
  | { kind: "more"; key: string; conversation: Conversation; hidden: number; open: boolean };

/** What a project heading shows. */
export type Heading = Pick<Project, "id" | "name" | "color">;

export function sessionKey(session: Pick<Session, "agent" | "session_id">): string {
  return `${session.agent}:${session.session_id}`;
}

/** More artifacts than this under one conversation fold all but the first two into 「还有 N 份资料」. */
const ARTIFACTS_SHOWN = 3;

/**
 * Each listed conversation with what it wrote and when it was active. `hits` counts the user's
 * messages a search found per conversation; with a search, only conversations it hit are kept.
 */
export function conversationsOf(
  sessions: Session[],
  artifacts: Artifact[],
  activity: SessionActivity[],
  hits: Map<string, Pick<ConversationMatches, "matches" | "title_highlights" | "source" | "preview">> | null,
): Conversation[] {
  const spans = new Map(activity.map((each) => [sessionKey(each), each.spans]));
  const written = new Map<string, Artifact[]>();
  for (const artifact of artifacts) {
    const key = sessionKey(artifact);
    written.set(key, [...(written.get(key) ?? []), artifact]);
  }
  return sessions.flatMap((session) => {
    const key = sessionKey(session);
    const found = hits?.get(key);
    if (hits !== null && found === undefined) return [];
    return [
      {
        session,
        artifacts: written.get(key) ?? [],
        spans: spans.get(key) ?? [],
        hits: found?.matches ?? 0,
        source: found?.source,
        preview: found?.preview,
        titleHighlights: found?.title_highlights,
      },
    ];
  });
}

/**
 * The tree's rows: with `grouped`, each project as a small heading (unclassified last), then its
 * conversations newest first, each followed by the artifacts it wrote. A closed project shows only
 * its heading; `open` holds the conversations whose folded artifacts the user expanded.
 */
export function treeRows(
  conversations: Conversation[],
  projects: Project[],
  grouped: boolean,
  closed: Set<string>,
  open: Set<string>,
): Row[] {
  const rows: Row[] = [];
  const colors = new Map(projects.map((project) => [project.id, project.color]));
  const pushConversations = (list: Conversation[]) => {
    for (const conversation of list) {
      const key = sessionKey(conversation.session);
      rows.push({ kind: "conversation", key, conversation });
      const all = conversation.artifacts;
      const expanded = open.has(key) || all.length <= ARTIFACTS_SHOWN;
      const shown = expanded ? all : all.slice(0, ARTIFACTS_SHOWN - 1);
      const folds = all.length > ARTIFACTS_SHOWN;
      shown.forEach((artifact, index) =>
        rows.push({
          kind: "artifact",
          key: `${key}:${artifact.path}`,
          conversation,
          artifact,
          color: colors.get(artifact.project_id) ?? null,
          end: !folds && index === shown.length - 1,
        }),
      );
      if (folds)
        rows.push({
          kind: "more",
          key: `${key}:more`,
          conversation,
          hidden: all.length - (ARTIFACTS_SHOWN - 1),
          open: expanded,
        });
    }
  };
  if (!grouped) {
    pushConversations(conversations);
    return rows;
  }
  // A project the list leaves out, whose conversations are all archived, still heads the archived
  // ones the user asked to see, under its folder's name as Catch names a project by default.
  const byProject = new Map<string, Conversation[]>();
  for (const conversation of conversations) {
    const id = conversation.session.project_id;
    const mine = byProject.get(id);
    if (mine === undefined) byProject.set(id, [conversation]);
    else mine.push(conversation);
  }
  const listed = new Set(projects.map((p) => p.id));
  const unlisted = [...byProject.keys()]
    .filter((id) => !listed.has(id))
    .map((id) => ({
      id,
      name:
        id
          .split(/[/\\]/u)
          .filter((part) => part !== "")
          .at(-1) ?? id,
      color: null,
    }));
  const headings: Heading[] = [...projects, ...unlisted];
  const pushGroup = (project: Heading, mine: Conversation[]) => {
    if (mine.length === 0) return;
    const times = mine.flatMap((c) => (c.session.updated_at === null ? [] : [c.session.updated_at]));
    const collapsed = closed.has(project.id);
    rows.push({
      kind: "project",
      key: `project:${project.id}`,
      project,
      conversations: mine.length,
      artifacts: mine.reduce((sum, c) => sum + c.artifacts.length, 0),
      last: times.length === 0 ? null : Math.max(...times),
      closed: collapsed,
    });
    if (!collapsed) pushConversations(mine);
  };
  for (const project of headings) {
    if (project.id !== "" && project.id !== pendingProjectId)
      pushGroup(project, byProject.get(project.id) ?? []);
  }
  const pending = headings.find((project) => project.id === pendingProjectId);
  if (pending) pushGroup(pending, byProject.get(pendingProjectId) ?? []);
  const unclassified = headings.find((project) => project.id === "");
  if (unclassified) pushGroup(unclassified, byProject.get("") ?? []);
  return rows;
}
