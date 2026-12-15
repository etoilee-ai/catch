// The fake's reads of stored data: each answers its field of `data` as given, or looks one up by key.
import type { AgentSkills, Api, ContextText, SearchResults, TerminalCommand } from "../../src/api";
import type { FakeContext } from "./fakeApi";
import { answerOf } from "./fakeData";

type Reads = Pick<
  Api,
  | "listAgents"
  | "listProjects"
  | "listSessions"
  | "hiddenProjects"
  | "projectChanges"
  | "placedSessions"
  | "sessionActivity"
  | "projectActivity"
  | "projectPurposes"
  | "firstRunDone"
  | "attentionList"
  | "folderAccess"
  | "projectOverview"
  | "projectContext"
  | "search"
  | "searchArtifacts"
  | "searchConversations"
  | "sessionContext"
  | "todayConversations"
  | "sourceHealth"
  | "sourceLocations"
  | "sourceDirectories"
  | "agentSkills"
  | "terminalCommand"
  | "excludedDirs"
  | "conversationsUnder"
  | "damagedCopiesKept"
  | "syncState"
  | "syncStall"
  | "watchProblem"
  | "listArtifacts"
  | "myPrompts"
  | "artifactChanges"
  | "artifactHistory"
  | "previewArtifact"
>;

const NO_TEXT: ContextText = { markdown: "", masked: 0 };
/** Default for tests that supply no agent Skill rows. */
const NO_SKILLS: AgentSkills = { command: "catch", library: null, agents: [] };
/** A build without a bundled command to put on PATH. */
const NO_COMMAND: TerminalCommand = {
  command: "catch",
  cli_included: false,
  location: "/usr/local/bin/catch",
  state: { kind: "absent", needs_admin: false },
};

/** Nothing found: the answer of a search the test states nothing for. */
export const NO_RESULTS: SearchResults = {
  conversations: [],
  prompts: [],
  artifacts: [],
  projects: [],
  left_out: { conversations: 0, prompts: 0, artifacts: 0, projects: 0 },
  truncated: { conversations: false, prompts: false, artifacts: false },
};

export function fakeReads({ data, read }: FakeContext): Reads {
  return {
    listAgents: async () => data.agents,
    listProjects: () => read(() => data.projects),
    listSessions: (projectId, agent, archived, limit) =>
      read(() => {
        if (data.sessionPage !== undefined)
          return answerOf(data.sessionPage, [projectId, agent, archived, limit]);
        const found = data.sessions.filter(
          (session) =>
            (projectId === null || session.project_id === projectId) &&
            (agent === null || session.agent === agent),
        );
        return { sessions: found.slice(0, limit), total: found.length };
      }),
    hiddenProjects: () => read(() => data.hiddenProjects ?? []),
    projectChanges: () => read(() => data.projectChanges ?? []),
    placedSessions: (projectId) => read(() => data.placed?.[projectId] ?? []),
    sessionActivity: (since, until, projectId) =>
      read(() => answerOf(data.sessionSpans ?? [], [since, until, projectId])),
    projectActivity: (starts, end) => read(() => answerOf(data.projectActivity ?? [], [starts, end])),
    projectPurposes: (ids) => read(() => ids.map((id) => data.overviews?.[id]?.purpose ?? null)),
    firstRunDone: async () => data.firstRunDone ?? true,
    attentionList: () =>
      read(() =>
        (data.attention ?? []).map((row) => ({
          ...row,
          session:
            row.session !== undefined
              ? row.session
              : (data.sessions.find(
                  (session) => session.agent === row.agent && session.session_id === row.session_id,
                ) ?? null),
        })),
      ),
    folderAccess: () => read(() => data.folderAccess ?? []),
    projectOverview: (projectId) =>
      read(() => ({ purpose: null, started_at: null, artifact_count: 0, ...data.overviews?.[projectId] })),
    projectContext: (...args) => read(() => answerOf(data.projectContext ?? NO_TEXT, args)),
    search: (query, bodies) => read(() => answerOf(data.search ?? NO_RESULTS, [query, bodies])),
    searchArtifacts: (query) => read(() => answerOf(data.searchArtifacts ?? [], [query])),
    searchConversations: (query) => read(() => answerOf(data.searchConversations ?? [], [query])),
    sessionContext: (...args) => read(() => answerOf(data.sessionContext ?? NO_TEXT, args)),
    todayConversations: (...args) => read(() => answerOf(data.todayConversations ?? NO_TEXT, args)),
    sourceHealth: () => read(() => data.sources),
    sourceLocations: async () => data.locations,
    sourceDirectories: () => read(() => data.sourceDirectories ?? {}),
    agentSkills: () => read(() => data.agentSkills ?? NO_SKILLS),
    terminalCommand: () => read(() => data.terminalCommand ?? NO_COMMAND),
    excludedDirs: () => read(() => data.excludedDirs),
    conversationsUnder: (dir) => read(() => data.conversationsUnder?.[dir] ?? 0),
    damagedCopiesKept: () => read(() => data.damagedCopies ?? false),
    syncState: async () => data.sync,
    syncStall: async () => data.syncStall ?? null,
    watchProblem: async () => data.watchProblem ?? null,
    listArtifacts: (projectId) =>
      read(() =>
        (data.artifacts ?? []).filter((artifact) => projectId === null || artifact.project_id === projectId),
      ),
    myPrompts: () => read(() => data.myPrompts ?? { prompts: [], common: [] }),
    artifactChanges: (path) => read(() => answerOf(data.artifactChanges?.[path] ?? [], [path])),
    artifactHistory: (path) =>
      read(() => answerOf(data.artifactHistories?.[path] ?? { writes: [], left_out: 0, more: 0 }, [path])),
    previewArtifact: (path) => read(() => data.previews?.[path] ?? { kind: "unavailable" }),
  };
}
