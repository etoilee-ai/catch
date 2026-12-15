import { queryOptions } from "@tanstack/react-query";

import type { Api, ChatEntry, ChatFileReferenceKind, ChatFileScope, Language } from "../api";

/**
 * The open native-chat connections and what each shows. Invalidating it reads them again; a
 * conversation's written history, its images and its turns' changes are keyed outside it.
 */
const CHAT = ["chat"] as const;
const CLI_UPDATES = ["chat-cli-update"] as const;
const CLI_INSTALLS = ["chat-cli-install"] as const;
const ATTENTION = ["attention"] as const;
const HISTORY = ["chat-history"] as const;
const HANDOFF = ["handoff-context"] as const;
const REFERENCES = ["chat-reference-preview"] as const;
const IMAGE = ["chat-image"] as const;
const TURN_CHANGES = ["turn-changes"] as const;

/** Where a conversation's files and images come from: its connection, or what its agent wrote. */
interface ChatScope {
  agent: string;
  sessionId: string;
  runtimeId: string | null;
  branchId?: string;
}

export const chatKeys = {
  all: CHAT,
  runtimes: [...CHAT, "runtimes"] as const,
  snapshot: (runtimeId: string | undefined) => [...CHAT, "snapshot", runtimeId] as const,
  /** Every conversation's written history. */
  histories: HISTORY,
  history: (agent: string, sessionId: string, branchId: string | undefined) =>
    [...HISTORY, agent, sessionId, branchId] as const,
  /** Follow-ups waiting for their turn: state of this window kept in the cache, never fetched. */
  followups: ["chat-followups"] as const,
  images: IMAGE,
  image: (
    { agent, sessionId, runtimeId, branchId }: ChatScope,
    entry: Pick<ChatEntry, "id" | "detail_bytes">,
  ) => [...IMAGE, agent, sessionId, runtimeId, branchId, entry.id, entry.detail_bytes] as const,
  /** The original behind a history image's thumbnail, read while its viewer is open. */
  imageOriginal: (
    { agent, sessionId, runtimeId, branchId }: ChatScope,
    entry: Pick<ChatEntry, "id" | "detail_bytes">,
  ) => [...IMAGE, agent, sessionId, runtimeId, branchId, entry.id, entry.detail_bytes, "original"] as const,
  allTurnChanges: TURN_CHANGES,
  turnChanges: (
    { agent, sessionId, runtimeId, branchId }: ChatScope,
    tools: Pick<ChatEntry, "id" | "detail_revision">[],
  ) => [...TURN_CHANGES, agent, sessionId, runtimeId, branchId, tools] as const,
  relays: ["relays"] as const,
  capabilities: ["chat-capabilities"] as const,
  /** Installation state, refreshed on window focus and after explicit maintenance. */
  cliUpdates: CLI_UPDATES,
  cliInstalls: CLI_INSTALLS,
  cliInstall: (agent: string) => [...CLI_INSTALLS, agent] as const,
  cliUpdate: (agent: string) => [...CLI_UPDATES, agent] as const,
  handoffContexts: HANDOFF,
  referencePreviews: REFERENCES,
  referencePreview: (
    scope: ChatFileScope,
    entry: string,
    target: string,
    kind: ChatFileReferenceKind,
    activation: string,
  ) =>
    [
      ...REFERENCES,
      scope.agent,
      scope.session_id,
      scope.runtime_id,
      scope.branch_id,
      scope.cwd,
      entry,
      target,
      kind,
      activation,
    ] as const,
  handoffContext: (agent: string, sessionId: string, language: Language) =>
    [...HANDOFF, agent, sessionId, language] as const,
  /** 要处理, of every set of live connections. */
  attention: ATTENTION,
  /** 要处理 while `live` runs and waits: see `attentionQuery`. */
  attentionWhile: (live: string) => [...ATTENTION, live] as const,
};

/** Each explicit activation reads the current file and rechecks its conversation authority. */
export function chatReferencePreviewQuery(
  api: Api,
  scope: ChatFileScope,
  entry: string,
  target: string,
  kind: ChatFileReferenceKind,
  activation: string,
) {
  return queryOptions({
    queryKey: chatKeys.referencePreview(scope, entry, target, kind, activation),
    queryFn: () => api.chatReferencePreview(scope, entry, target, kind),
    retry: false,
    gcTime: 0,
  });
}

/** The open native-chat connections, metadata only; reloaded whenever one changes. */
export function chatRuntimesQuery(api: Api) {
  return queryOptions({ queryKey: chatKeys.runtimes, queryFn: () => api.chatList() });
}

/** What an agent wrote down of a conversation, or of one of its branches. */
export function chatHistoryQuery(api: Api, agent: string, sessionId: string, branchId: string | undefined) {
  return queryOptions({
    queryKey: chatKeys.history(agent, sessionId, branchId),
    // The revision cache weakly references this root; React Query must retain that same object.
    structuralSharing: false,
    queryFn: () =>
      branchId ? api.chatHistory(agent, sessionId, branchId) : api.chatHistory(agent, sessionId),
  });
}

/** The conversations handed off from another one, each with the one it came from. */
export function chatRelaysQuery(api: Api) {
  return queryOptions({ queryKey: chatKeys.relays, queryFn: () => api.chatRelays() });
}

/** Whether each agent's native chat is available, and why not. */
export function chatCapabilitiesQuery(api: Api) {
  // Recovery owns foreground checks so visibility changes cannot probe a half-installed CLI.
  return queryOptions({
    queryKey: chatKeys.capabilities,
    queryFn: () => api.chatCapabilities(),
    refetchOnWindowFocus: false,
  });
}

export function cliUpdateQuery(api: Api, agent: string) {
  return queryOptions({
    queryKey: chatKeys.cliUpdate(agent),
    queryFn: () => api.chatCliUpdatePlan(agent),
    refetchOnWindowFocus: false,
  });
}

export function cliReleaseQuery(api: Api, agent: string) {
  return queryOptions({
    queryKey: [...chatKeys.cliUpdate(agent), "release"],
    queryFn: () => api.chatCheckCliUpdate(agent),
    gcTime: 0,
    networkMode: "always",
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

export function cliInstallQuery(api: Api, agent: string) {
  return queryOptions({
    queryKey: chatKeys.cliInstall(agent),
    queryFn: () => api.chatCliInstallPlan(agent),
    refetchOnWindowFocus: false,
  });
}

export function cliInstallPlansQuery(api: Api, agents: string[]) {
  return queryOptions({
    queryKey: [...chatKeys.cliInstalls, "onboarding", agents],
    queryFn: () =>
      Promise.all(agents.map(async (agent) => ({ agent, plan: await api.chatCliInstallPlan(agent) }))),
    enabled: agents.length > 0,
    refetchOnWindowFocus: false,
  });
}

/** A conversation as Markdown to paste into another agent, in `language`. */
export function handoffContextQuery(api: Api, agent: string, sessionId: string, language: Language) {
  return queryOptions({
    queryKey: chatKeys.handoffContext(agent, sessionId, language),
    queryFn: () => api.sessionContext(agent, sessionId, language),
  });
}

/**
 * 要处理: the conversations Catch ran that need the user. `live` names which connections run and
 * which wait for the user, so the list is read again when a turn starts, ends or asks.
 */
export function attentionQuery(api: Api, live: string) {
  return queryOptions({ queryKey: chatKeys.attentionWhile(live), queryFn: () => api.attentionList() });
}
