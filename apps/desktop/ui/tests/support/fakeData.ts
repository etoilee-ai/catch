// What a test gives the fake API (fakeApi.ts): each field is the answer of one method, read when
// the method is called, so a test may change `data` after rendering as a sync would.
import type { UiUsage } from "@catch/bindings";

import type {
  Agent,
  AgentSkills,
  Artifact,
  ArtifactPreview,
  ArtifactHit,
  ArtifactChange,
  ArtifactHistory,
  AttentionItem,
  ContextText,
  ConversationMatches,
  Excluded,
  FolderAccess,
  MyPrompts,
  Project,
  ProjectActivity,
  ProjectChanges,
  ProjectOverview,
  QuitStatus,
  SearchResults,
  Session,
  SessionActivity,
  SessionPage,
  SourceHealth,
  SourceLocation,
  SyncStall,
  SyncState,
  TerminalCommand,
  TelemetrySettings,
  WatchProblem,
} from "../../src/api";
import type {
  ChatCapability,
  CliUpdateView,
  CliUpdateResult,
  CliInstallView,
  CliInstallResult,
  ChatDelta,
  ChatFileIssue,
  ChatFilePreview,
  ChatFileReferenceKind,
  ChatFileScope,
  ChatHandoff,
  ChatHistory,
  ChatRelay,
  ChatSnapshot,
  ChatSteerOutcome,
} from "../../src/api/chat-api";
import type { UpdateChannel } from "../../src/api/updates";

/**
 * An answer a test states: the value itself, or a function of the call's arguments for a method
 * whose answer depends on them (the activity of a range, the results of a query). A function may
 * return a promise, to hold the answer until the test releases it.
 */
export type Answer<T, Args extends unknown[]> = T | ((...args: Args) => T | Promise<T>);

/** A 要处理 row; without `session` the fake looks the conversation up in `sessions` by its key. */
export type FakeAttention = Omit<AttentionItem, "session"> & { session?: Session | null };

/** The preview of one file reference, found by every field of the call that asked for it. */
export interface ReferencePreviewAnswer {
  scope: ChatFileScope;
  entryId: string;
  target: string;
  kind: ChatFileReferenceKind;
  result: ChatFilePreview | ChatFileIssue;
}

export interface FakeData {
  agents: Agent[];
  /** `listProjects`, in the order given: which projects show and their order are the engine's. */
  projects: Project[];
  /** `listSessions` keeps those of the project and agent asked for, up to the limit, in this order. */
  sessions: Session[];
  /** `listSessions` when the test states the page itself, for archived or hidden conversations. */
  sessionPage?: Answer<SessionPage, [string | null, string | null, boolean, number]>;
  hiddenProjects?: Project[];
  projectChanges?: ProjectChanges[];
  /** The conversations placed by hand, by project id. */
  placed?: Record<string, Session[]>;
  /** `projectOverview` by project id; `projectPurposes` reads the `purpose` of each. */
  overviews?: Record<string, Partial<ProjectOverview>>;
  projectActivity?: Answer<ProjectActivity[], [number[], number]>;
  sessionSpans?: Answer<SessionActivity[], [number, number, string | null]>;
  firstRunDone?: boolean;
  attention?: FakeAttention[];
  folderAccess?: FolderAccess[];
  projectContext?: Answer<ContextText, [string, string]>;
  sessionContext?: Answer<ContextText, [string, string, string]>;
  todayConversations?: Answer<ContextText, [number, string]>;
  search?: Answer<SearchResults, [string, boolean | undefined]>;
  searchArtifacts?: Answer<ArtifactHit[], [string]>;
  searchConversations?: Answer<ConversationMatches[], [string]>;
  sources: SourceHealth[];
  locations: SourceLocation[];
  sourceDirectories?: Partial<Record<string, string>>;
  agentSkills?: AgentSkills;
  terminalCommand?: TerminalCommand;
  diagnostics?: string;
  excludedDirs: string[];
  /** `conversationsUnder` by the directory exactly as asked. */
  conversationsUnder?: Record<string, number>;
  /** `excludeDir`'s answer by the directory exactly as asked; the fake rejects one it lacks. */
  excluded?: Record<string, Excluded>;
  damagedCopies?: boolean;
  sync: SyncState;
  syncStall?: SyncStall;
  watchProblem?: WatchProblem;
  /** `listArtifacts(null)`; a project id keeps the artifacts with that `project_id`. */
  artifacts?: Artifact[];
  myPrompts?: MyPrompts;
  /** `previewArtifact` by path; the same object each time, `unavailable` for a path not given. */
  previews?: Record<string, ArtifactPreview>;
  artifactChanges?: Record<string, Answer<ArtifactChange[], [string]>>;
  artifactHistories?: Record<string, Answer<ArtifactHistory, [string]>>;
  /** When set, reads reject with it. */
  failure?: unknown;
  /** When set, writes reject with it and change nothing. */
  writeFailure?: unknown;

  // Chat: looked up by agent and session id, or by runtime id.
  histories?: ChatHistory[];
  branchHistories?: (ChatHistory & { branchId: string })[];
  /** Raw image details by entry id, for entries whose text is not the image. */
  imageDetails?: Record<string, string>;
  referencePreviews?: ReferencePreviewAnswer[];
  /** Live connections: `chatOpen` answers the one of the conversation, `chatList` all of them. */
  runtimes?: ChatSnapshot[];
  /** Recorded `chatChanges` replies by runtime and the cursor sent; otherwise a reset delta. */
  changeReplies?: Readonly<Record<string, readonly { cursor: number | null; delta: ChatDelta }[]>>;
  /** `chatOpen`'s rejection for a conversation with no runtime in `runtimes`. */
  chatOpenFailure?: unknown;
  /** When set, chat calls reject with an `Error` of this message. */
  chatFailure?: string;
  capabilities?: ChatCapability[];
  cliUpdatePlan?: Answer<CliUpdateView, [string]>;
  cliUpdateResult?: Answer<CliUpdateResult, [string, string]>;
  cliInstallPlan?: Answer<CliInstallView, [string]>;
  cliInstallResult?: Answer<CliInstallResult, [string, boolean]>;
  relays?: ChatRelay[];
  handoff?: Answer<
    ChatHandoff,
    [string, string, string, { context: string; instruction: string }, string | null]
  >;
  handoffStart?: Answer<ChatSnapshot, [string]>;
  steer?: Answer<ChatSteerOutcome, [string, number, string]>;
  /** `chatRedact`; without it the text comes back unchanged with nothing masked. */
  redacted?: Answer<ContextText, [string]>;
  fileHistory?: Record<string, string>;

  // What only the desktop shell answers.
  home: string;
  appVersion?: string;
  updates?: UpdateChannel;
  updateShutdownFailure?: unknown;
  quitStatus?: QuitStatus;
  /** Every text `copyText` got, latest last. */
  clipboard?: string[];
  copyFailure?: unknown;
  /** What the system's directory dialog returns; without it the user cancels. */
  pickedDirectory?: string;
  telemetry?: TelemetrySettings;
  /** Every usage event `track` got. */
  tracked?: UiUsage[];
}

/** The value of `answer` for `args`. */
export function answerOf<T, Args extends unknown[]>(answer: Answer<T, Args>, args: Args): Promise<T> {
  return Promise.resolve(
    typeof answer === "function" ? (answer as (...args: Args) => T | Promise<T>)(...args) : answer,
  );
}
