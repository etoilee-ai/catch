import type {
  LibraryFolders_Serialize,
  LibraryFolder,
  LibraryProject_Serialize,
  ActiveSpan,
  AgentActivity,
  AgentInfo,
  AgentSkill,
  AgentSkills,
  ArtifactHit_Serialize,
  AttentionItem_Serialize,
  AttentionState_Serialize,
  ArtifactKind,
  ArtifactChange,
  ArtifactHistory_Serialize,
  ArtifactWrite_Serialize,
  ArtifactPreview_Serialize as ArtifactPreview,
  Artifact_Serialize,
  Changes,
  CommandError,
  CommonPrompt_Serialize,
  ContextText,
  Excluded,
  FolderAccess,
  FolderAccessState,
  GroupingIssue,
  GroupingReason,
  Language,
  MergedProject,
  MyPrompts_Serialize,
  ProjectActivity,
  ProjectChange_Deserialize,
  ProjectChanges,
  ProjectOverview_Serialize,
  ProjectPurpose,
  ProjectSummary_Serialize,
  ProtectedFolder,
  Prompt_Serialize,
  QuarantineReason,
  QuitStatus,
  ReadProblem,
  SearchResults_Serialize,
  SkillState,
  StoreRecovery_Serialize,
  TerminalCommand,
  TerminalCommandState,
  ConversationMatches_Serialize,
  SessionActivity,
  SessionPage_Serialize,
  SessionSummary_Serialize,
  SourceHealth_Serialize,
  SourceLocation,
  SyncStall_Serialize,
  SyncState_Serialize,
  UiHealth,
  UiPage,
  WatchProblem,
} from "@catch/bindings";

import type { ChatApi } from "./chat-api";
import type { ShellApi } from "./shell-api";
import type { TelemetryApi } from "./telemetry-api";

export type { CopiedContext, TelemetrySettings, TelemetryStream, UiUsage } from "./telemetry-api";
export type { Changes };
export type Agent = AgentInfo;
export type Artifact = Artifact_Serialize;
export type ArtifactHistory = ArtifactHistory_Serialize;
export type ArtifactWrite = ArtifactWrite_Serialize;
export type LibraryFolders = LibraryFolders_Serialize;
export type LibraryProject = LibraryProject_Serialize;
export type { LibraryFolder };
export type Project = ProjectSummary_Serialize;
export type ProjectOverview = ProjectOverview_Serialize;
export type Session = SessionSummary_Serialize;
export type SessionPage = SessionPage_Serialize;
export type SourceHealth = SourceHealth_Serialize;
export type SyncState = SyncState_Serialize;
export type SyncStall = SyncStall_Serialize;
export type SearchResults = SearchResults_Serialize;
export type ConversationMatches = ConversationMatches_Serialize;
export type ArtifactHit = ArtifactHit_Serialize;
export type AttentionItem = AttentionItem_Serialize;
export type AttentionState = AttentionState_Serialize;
export type Prompt = Prompt_Serialize;
export type CommonPrompt = CommonPrompt_Serialize;
export type MyPrompts = MyPrompts_Serialize;
/** One thing the user changes about a project; `null` text puts back what Catch finds by itself. */
export type ProjectChange = ProjectChange_Deserialize;
export type StoreRecovery = StoreRecovery_Serialize;
export { pendingProjectId, isConfirmedProject } from "../lib/projectGroups";

export type {
  AgentSkill,
  AgentSkills,
  SkillState,
  TerminalCommand,
  TerminalCommandState,
  GroupingIssue,
  GroupingReason,
  ActiveSpan,
  FolderAccess,
  FolderAccessState,
  ProtectedFolder,
  QuarantineReason,
  QuitStatus,
  ReadProblem,
  AgentActivity,
  ArtifactKind,
  ArtifactChange,
  ArtifactHistory_Serialize,
  ArtifactWrite_Serialize,
  ArtifactPreview,
  CommandError,
  ContextText,
  Excluded,
  Language,
  MergedProject,
  SessionActivity,
  ProjectActivity,
  ProjectPurpose,
  ProjectChanges,
  SourceLocation,
  UiHealth,
  UiPage,
  WatchProblem,
};

/** Everything the UI asks of the desktop shell. */
export interface Api extends ChatApi, ShellApi, TelemetryApi {
  /** Identifies the interactive browser preview using the sample data. */
  readonly samplePreview?: boolean;
  listAgents(): Promise<Agent[]>;
  listProjects(): Promise<Project[]>;
  /**
   * The `limit` most recently active sessions of one project (`""` for unclassified sessions), or
   * of all projects for `null`, only those of `agent` unless it is `null`, and the ones the user
   * archived in their agent only with `archived`, with how many there are in all.
   */
  listSessions(
    projectId: string | null,
    agent: string | null,
    archived: boolean,
    limit: number,
  ): Promise<SessionPage>;
  /** The projects the user hid, which the project list leaves out, most recently active first. */
  hiddenProjects(): Promise<Project[]>;
  /**
   * Makes `changes` to a project in one write, all or none, and keeps the rest the user set.
   * Rejects saying why while another process writes.
   */
  changeProject(projectId: string, changes: ProjectChange[], editReceipt?: string): Promise<void>;
  /**
   * For every project something was merged into or placed in by hand: the projects merged into it,
   * by the names the user knows them by, and how many conversations it holds by hand.
   */
  projectChanges(): Promise<ProjectChanges[]>;
  /** Shows `projectId`'s conversations as part of `into` until the merge is undone. */
  mergeProject(projectId: string, into: string, editReceipt?: string): Promise<void>;
  /** Lists `projectId` on its own again. */
  unmergeProject(projectId: string, editReceipt?: string): Promise<void>;
  /** Puts a conversation into `projectId` by hand, or back where Catch groups it for `null`. */
  placeSession(
    agent: string,
    sessionId: string,
    projectId: string | null,
    editReceipt?: string,
  ): Promise<void>;
  /** The conversations in `projectId` that the user put there by hand, most recently active first. */
  placedSessions(projectId: string): Promise<Session[]>;
  /**
   * Activity intersecting `[since, until)` (milliseconds) in one project or all projects.
   * Spans group messages and tool calls no more than five minutes apart, oldest first,
   * with at most five minutes of edge context from longer stretches.
   */
  sessionActivity(since: number, until: number, projectId: string | null): Promise<SessionActivity[]>;
  /**
   * Per project the list shows (`""`: unclassified) and agent: how many conversations it holds, and
   * for each span from one of `starts` (ascending, in milliseconds) to the next, the last to `end`,
   * how many of them had a message in it.
   */
  projectActivity(starts: number[], end: number): Promise<ProjectActivity[]>;
  /** What each of `projectIds` is for, in order, as `projectOverview` says it, read in one go. */
  projectPurposes(projectIds: string[]): Promise<(ProjectPurpose | null)[]>;
  /** Whether the user already entered Catch from the first-run screen; before any data, not. */
  firstRunDone(): Promise<boolean>;
  /** Records that the user entered Catch from the first-run screen. */
  finishFirstRun(): Promise<void>;
  /**
   * 要处理: the conversations Catch ran that need the user, most urgent first, each with why
   * (ADR-0007). Conversations run anywhere else never appear.
   */
  attentionList(): Promise<AttentionItem[]>;
  /** The user has the conversation open: how its turn ended so far no longer needs them. */
  viewChat(agent: string, sessionId: string): Promise<void>;
  /** Leaves the conversation out of 要处理 until Catch starts another turn in it. */
  ignoreChat(agent: string, sessionId: string): Promise<void>;
  /** Shows a listed project's directory, shown or hidden, in Finder or File Explorer. */
  revealProject(projectId: string): Promise<void>;
  /**
   * The folders macOS protects that hold listed projects, and what macOS answered in each
   * (ADR-0011). Empty on Windows, which protects none.
   */
  folderAccess(): Promise<FolderAccess[]>;
  /** Reads in `folder` because the user asked to, so macOS asks them now; resolves once answered. */
  requestFolderAccess(folder: ProtectedFolder): Promise<void>;
  /** What a project is for, when it started and how many artifacts it has (`""`: unclassified). */
  projectOverview(projectId: string): Promise<ProjectOverview>;
  /**
   * A project (`""`: unclassified) as Markdown to paste into another agent, with secrets masked:
   * what it is for, its latest conversations and artifacts.
   */
  projectContext(projectId: string, language: Language): Promise<ContextText>;
  /**
   * What `query` finds among the user's own words, artifacts' file names and project names: every
   * whitespace-separated term must match, ignoring case.
   */
  search(query: string, bodies?: boolean): Promise<SearchResults>;
  /** All visible artifact matches, before project and kind filters. */
  searchArtifacts(query: string): Promise<ArtifactHit[]>;
  /**
   * Every conversation whose prompts `query` finds, as `search` finds them, with how many it finds
   * in each, most recently active first; unlike `search`, without a limit.
   */
  searchConversations(query: string): Promise<ConversationMatches[]>;
  /** One conversation as Markdown to paste into another agent, with secrets masked. */
  sessionContext(agent: string, sessionId: string, language: Language): Promise<ContextText>;
  /** The conversations active since `since` (local midnight, in milliseconds) as Markdown. */
  todayConversations(since: number, language: Language): Promise<ContextText>;
  /** Each agent's sources: what was read, what could not be, and when all was last read. */
  sourceHealth(): Promise<SourceHealth[]>;
  /** Where each agent keeps its sessions and whether it exists; it needs nothing read yet. */
  sourceLocations(): Promise<SourceLocation[]>;
  sourceDirectories(): Promise<Partial<Record<string, string>>>;
  setSourceDirectory(agent: string, directory: string | null): Promise<void>;
  rescanSources(): Promise<void>;
  /** Where each agent reads Catch's Skill and what is there, while the app carries its CLI. */
  agentSkills(): Promise<AgentSkills>;
  /** Writes Catch's Skill for one agent, at the user's request (ADR-0015 §6). */
  installAgentSkill(agent: string): Promise<void>;
  /** Deletes Catch's Skill for one agent and nothing else in its folder. */
  removeAgentSkill(agent: string): Promise<void>;
  /** Shows the folder of one agent's Skill in Finder or File Explorer; it is not opened. */
  revealAgentSkill(agent: string): Promise<void>;
  /** Where the app's command goes on `PATH` and whose what is there (ADR-0015 §3). */
  terminalCommand(): Promise<TerminalCommand>;
  /**
   * Puts the command on `PATH`, or repairs Catch's link after the app moved, at the user's request;
   * macOS may ask for an administrator first, and closing that request changes nothing.
   */
  addTerminalCommand(): Promise<void>;
  /** Takes off `PATH` only what Catch put there. */
  removeTerminalCommand(): Promise<void>;
  /** Shows where the command goes in Finder or File Explorer; it is not opened. */
  revealTerminalCommand(): Promise<void>;
  /** Text to copy into a bug report; it holds no conversation content. */
  diagnostics(): Promise<string>;
  /** The directories whose conversations Catch does not keep, as stored. */
  excludedDirs(): Promise<string[]>;
  /** How many conversations excluding `dir` would delete now, to tell the user before they decide. */
  conversationsUnder(dir: string): Promise<number>;
  /** Whether excluding a directory also deletes damaged data files a restore kept, which the confirmation says. */
  damagedCopiesKept(): Promise<boolean>;
  /**
   * Deletes what Catch holds of the conversations that ran in `dir` or below it and keeps none of
   * them again; resolves to the directory as stored and how many were deleted. Rejects saying why
   * while another process writes.
   */
  excludeDir(dir: string): Promise<Excluded>;
  /** Keeps `dir`'s conversations again; the sync that follows reads their files anew. */
  includeDir(dir: string): Promise<void>;
  syncState(): Promise<SyncState>;
  /** The step sync has been stuck on for long, while it is; `null` otherwise. */
  syncStall(): Promise<SyncStall | null>;
  /** Why new content waits for the periodic sync, while it does; `null` while files are watched. */
  watchProblem(): Promise<WatchProblem | null>;
  retrySync(): Promise<void>;
  /**
   * Recovers damaged data as a failed sync offers: repairs it from the backups, or goes back to
   * one. The sync state shows the outcome.
   */
  recoverFromBackups(): Promise<void>;
  /** The artifacts of one project (`""` for unclassified), or of all projects for `null`, newest first. */
  listArtifacts(projectId: string | null): Promise<Artifact[]>;
  /** Recorded writes behind this path, with no project-file or transcript IO. */
  artifactChanges(path: string): Promise<ArtifactChange[]>;
  artifactHistory(path: string): Promise<ArtifactHistory>;
  /**
   * Opens a listed artifact, or a file a listed page uses, in its default app. Rejects with a
   * `file_missing` error when the file was moved or deleted.
   */
  openArtifact(path: string): Promise<void>;
  /** Shows a listed artifact, or a file a listed page uses, in Finder or File Explorer. */
  revealArtifact(path: string): Promise<void>;
  /** Every prompt the user sent, most recent first, and 常用: repeated sentences, then marked ones. */
  myPrompts(): Promise<MyPrompts>;
  /** Puts the sentence of a prompt or of a 常用 entry in 常用, or takes it out. */
  setPromptCommon(sentence: string, common: boolean): Promise<void>;
  /**
   * A listed artifact as the projects page shows it in place: its text, a picture, or that it can
   * only be opened in its own app. Rejects with `file_missing` when the file is gone.
   */
  previewArtifact(path: string): Promise<ArtifactPreview>;
  /**
   * Calls `onChange` with what changed whenever data, settings or sync state changed; resolves to
   * an unsubscribe function. Edit notifications include the receipts supplied with the writes.
   */
  onDataChanged(onChange: (changes: Changes, receipts?: readonly string[]) => void): Promise<() => void>;
}

/** The first sync has not finished, so there is nothing to read yet; this is not an empty result. */
export function isNoDataYet(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as CommandError).kind === "no_data_yet";
}

/** The last sync could not read some sources, so an empty list would not be true. */
export function isSourcesUnread(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as CommandError).kind === "sources_unread";
}

/** The file asked for was moved or deleted after the agent wrote it. */
export function isFileMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as CommandError).kind === "file_missing";
}

/** macOS refuses Catch the protected folder the file is in (ADR-0011); System Settings changes it. */
export function isFileNotAllowed(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as CommandError).kind === "file_not_allowed";
}

/** The project was merged, excluded or forgotten after the list showing it was read. */
export function isProjectNotListed(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as CommandError).kind === "project_not_listed";
}

export function isNotOpenable(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as CommandError).kind === "not_openable";
}

/** An absent or moved working directory is recoverable in the same conversation pane. */
export function chatDirectoryError(error: unknown): { path: string | null } | null {
  if (typeof error !== "object" || error === null) return null;
  const command = error as CommandError;
  return command.kind === "chat_directory" ? { path: command.path ?? null } : null;
}

/** A launch can discover a changed CLI after the capability query was cached. */
export function chatSetupError(error: unknown) {
  if (typeof error !== "object" || error === null) return null;
  const command = error as CommandError;
  return command.kind === "chat_setup" ? command.reason : null;
}

/** Only a typed temporary backend failure gets one automatic query retry. */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 1 || typeof error !== "object" || error === null) return false;
  const command = error as CommandError;
  return (
    (command.kind === "failed" ||
      command.kind === "store" ||
      command.kind === "sync_failed" ||
      command.kind === "update_check_failed") &&
    command.retryable === true
  );
}
