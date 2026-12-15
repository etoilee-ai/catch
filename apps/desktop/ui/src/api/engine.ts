// Engine previews and e2e-engine use catch-dev-server through Vite's HTTP proxy (ADR-0013).
// Reads, edits, recorded history and live chat use the real core; events carry write receipts
// and chat changes. Only native shell calls use explicitly named fixed stand-ins.
// Vite refuses this development transport in release builds.
import type { Api } from "./api";
import { type ChatDetailWire, resolveChatDetail } from "./chat-detail";
import { historyRefresh } from "./history-refresh";
import { nativeStandIn } from "./preview-native";
import { connect, listenToChats } from "./engine-events";

const ENGINE = "/__engine/api/";
let current: ReturnType<typeof connect> | undefined;

/**
 * Asks the engine for `method` with `args`, a read or an edit it takes; its error rejects as the
 * shell's IPC error does.
 */
async function read<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`${ENGINE}${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw new Error(`Engine read ${method}: HTTP ${response.status}`);
  const answer: unknown = await response.json();
  if (
    typeof answer !== "object" ||
    answer === null ||
    Array.isArray(answer) ||
    "ok" in answer === "error" in answer
  ) {
    throw new Error(`Engine read ${method}: invalid response`);
  }
  if ("error" in answer) throw answer.error;
  return (answer as { ok: T }).ok;
}

/**
 * Sends an edit the server takes, once the events stream listens, and makes sure its receipt is
 * heard: when the stream dropped or was replaced while it was written, its announcement may be
 * lost, so everything is read again for it.
 */
async function edit<T>(
  method: string,
  args: Record<string, unknown> & { editReceipt?: string | null },
): Promise<T> {
  const editReceipt = args.editReceipt;
  const stream = current;
  await stream?.listening;
  const dropsBefore = stream?.drops;
  const connectedBefore = stream?.connected;
  if (editReceipt) stream?.pending.add(editReceipt);
  try {
    const answer = await read<T>(method, args);
    if (!editReceipt) return answer;
    if (stream !== current) current?.catchUp([editReceipt]);
    else if (stream && !stream.heard.delete(editReceipt)) {
      if (!connectedBefore || !stream.connected || stream.drops !== dropsBefore)
        stream.catchUp([editReceipt]);
      else stream.unheard.add(editReceipt);
    }
    return answer;
  } finally {
    if (editReceipt) {
      stream?.pending.delete(editReceipt);
      stream?.heard.delete(editReceipt);
    }
  }
}

export const api: Api = {
  ...nativeStandIn,
  // The fixture is sample data: `vite --mode engine` says so, and so does a test that asks.
  samplePreview:
    import.meta.env.DEV || new URLSearchParams(globalThis.location?.search).has("sample-preview"),
  libraryFolders: (project) => read("libraryFolders", { project }),
  libraryConversation: (agent, sessionId) => read("libraryConversation", { agent, sessionId }),
  libraryDocuments: (folder) => read("libraryDocuments", { folder }),
  libraryToday: (since) => read("libraryToday", { since }),
  libraryBody: (relative) => read("libraryBody", { relative }),
  localData: (preview, dir) => read("localData", { preview, dir }),
  cleanData: async (all, confirmation) => {
    await edit("cleanData", { all, confirmation });
  },
  resumeCollection: async () => {
    await edit("resumeCollection", {});
  },
  markdownGeneration: () => read("markdownGeneration"),
  setMarkdownGeneration: async (enabled) => {
    await edit("setMarkdownGeneration", { enabled });
  },
  markdownLibrary: () => read("markdownLibrary"),
  moveMarkdownLibrary: (parent) => edit("moveMarkdownLibrary", { parent }),
  setSourceDirectory: async (agent, directory) => {
    await edit("setSourceDirectory", { agent, directory });
  },
  retrySync: async () => {
    await edit("retrySync", {});
  },
  recoverFromBackups: async () => {
    await edit("recoverFromBackups", {});
  },
  damagedCopiesKept: () => read("damagedCopiesKept"),
  chatReferencePreview: (scope, entryId, target, kind) =>
    read("chatReferencePreview", { scope, entryId, target, kind }),
  chatFileHistory: (agent, sessionId, runtimeId, path) =>
    read("chatFileHistory", { agent, sessionId, runtimeId, path }),
  chatPrepareHandoff: (agent, sessionId, target, text, workingDirectory) =>
    read("chatPrepareHandoff", { agent, sessionId, target, text, workingDirectory }),
  chatStartHandoff: (id) => read("chatStartHandoff", { id }),
  chatDiscardHandoff: async (id) => {
    await read("chatDiscardHandoff", { id });
  },
  chatRelays: () => read("chatRelays"),
  chatRedact: (text) => read("chatRedact", { text }),
  chatCopy: async (text) => {
    const masked = await read<{ markdown: string }>("chatRedact", { text });
    await nativeStandIn.copyText(masked.markdown);
  },
  folderAccess: () => read("folderAccess"),
  requestFolderAccess: async (folder) => {
    await edit("requestFolderAccess", { folder });
  },
  listAgents: () => read("listAgents"),
  homeDir: () => read("homeDir"),
  syncState: () => read("syncState"),
  syncStall: () => read("syncStall"),
  watchProblem: () => read("watchProblem"),
  firstRunDone: () => read("firstRunDone"),
  listProjects: () => read("listProjects"),
  hiddenProjects: () => read("hiddenProjects"),
  projectChanges: () => read("projectChanges"),
  excludedDirs: () => read("excludedDirs"),
  listSessions: (projectId, agent, archived, limit) =>
    read("listSessions", { projectId, agent, archived, limit }),
  placedSessions: (projectId) => read("placedSessions", { projectId }),
  projectOverview: (projectId) => read("projectOverview", { projectId }),
  projectPurposes: (projectIds) => read("projectPurposes", { projectIds }),
  listArtifacts: (projectId) => read("listArtifacts", { projectId }),
  artifactChanges: (path) => read("artifactChanges", { path }),
  artifactHistory: (path) => read("artifactHistory", { path }),
  previewArtifact: (path) => read("previewArtifact", { path }),
  search: (query, bodies = false) => read("search", { query, bodies }),
  searchArtifacts: (query) => read("searchArtifacts", { query }),
  searchConversations: (query) => read("searchConversations", { query }),
  sessionActivity: (since, until, projectId) => read("sessionActivity", { since, until, projectId }),
  projectActivity: (starts, end) => read("projectActivity", { starts, end }),
  attentionList: () => read("attentionList"),
  myPrompts: () => read("myPrompts"),
  conversationsUnder: (dir) => read("conversationsUnder", { dir }),
  projectContext: (projectId, language) => read("projectContext", { projectId, language }),
  sessionContext: (agent, sessionId, language) => read("sessionContext", { agent, sessionId, language }),
  todayConversations: (since, language) => read("todayConversations", { since, language }),
  sourceHealth: () => read("sourceHealth"),
  sourceLocations: () => read("sourceLocations"),
  agentSkills: () => read("agentSkills"),
  installAgentSkill: async (agent) => {
    await read("installAgentSkill", { agent });
  },
  removeAgentSkill: async (agent) => {
    await read("removeAgentSkill", { agent });
  },
  terminalCommand: () => read("terminalCommand"),
  addTerminalCommand: async () => {
    await read("addTerminalCommand");
  },
  removeTerminalCommand: async () => {
    await read("removeTerminalCommand");
  },
  sourceDirectories: () => read("sourceDirectories"),
  chatHistory: historyRefresh((agent, sessionId, branchId, knownRevision) =>
    read("chatHistory", { agent, sessionId, branchId, knownRevision }),
  ),
  chatHistoryDetail: (agent, sessionId, entryId, branchId) =>
    read<ChatDetailWire>("chatHistoryDetail", { agent, sessionId, entryId, branchId: branchId ?? null }).then(
      resolveChatDetail,
    ),
  chatHistoryImage: (agent, sessionId, entryId, branchId) =>
    read<ChatDetailWire>("chatHistoryImage", { agent, sessionId, entryId, branchId: branchId ?? null }).then(
      resolveChatDetail,
    ),
  changeProject: async (projectId, changes, editReceipt) => {
    await edit("changeProject", { projectId, changes, editReceipt: editReceipt ?? null });
  },
  mergeProject: async (projectId, into, editReceipt) => {
    await edit("mergeProject", { projectId, into, editReceipt: editReceipt ?? null });
  },
  unmergeProject: async (projectId, editReceipt) => {
    await edit("unmergeProject", { projectId, editReceipt: editReceipt ?? null });
  },
  placeSession: async (agent, sessionId, projectId, editReceipt) => {
    await edit("placeSession", { agent, sessionId, projectId, editReceipt: editReceipt ?? null });
  },
  excludeDir: (dir) => edit("excludeDir", { dir }),
  includeDir: async (dir) => {
    await edit("includeDir", { dir });
  },
  setPromptCommon: async (sentence, common) => {
    await edit("setPromptCommon", { sentence, common });
  },
  viewChat: async (agent, sessionId) => {
    await edit("viewChat", { agent, sessionId });
  },
  ignoreChat: async (agent, sessionId) => {
    await edit("ignoreChat", { agent, sessionId });
  },
  finishFirstRun: async () => {
    await edit("finishFirstRun", {});
  },
  rescanSources: async () => {
    await edit("rescanSources", {});
  },
  chatCapabilities: () => read("chatCapabilities"),
  chatCliUpdatePlan: (agent) => read("chatCliUpdatePlan", { agent }),
  chatCheckCliUpdate: (agent) => read("chatCheckCliUpdate", { agent }),
  chatCliInstallPlan: (agent) => read("chatCliInstallPlan", { agent }),
  chatCliAuthStatus: (agent) => read("chatCliAuthStatus", { agent }),
  chatInstallCli: (agent, signIn) => read("chatInstallCli", { agent, signIn }),
  chatCancelCliInstall: (agent, operation) => read("chatCancelCliInstall", { agent, operation }),
  chatUpdateCli: (agent, planId) => read("chatUpdateCli", { agent, planId }),
  chatOpen: (agent, sessionId) => read("chatOpen", { agent, sessionId }),
  chatList: () => read("chatList"),
  chatSnapshot: (runtimeId) => read("chatSnapshot", { runtimeId }),
  chatChanges: (runtimeId, cursor) => read("chatChanges", { runtimeId, cursor }),
  chatPrompt: async (runtimeId, text) => {
    await read("chatPrompt", { runtimeId, text });
  },
  chatSteer: (runtimeId, turn, text) => read("chatSteer", { runtimeId, turn, text }),
  chatCancel: async (runtimeId) => {
    await read("chatCancel", { runtimeId });
  },
  chatRespond: async (runtimeId, requestId, answerJson) => {
    await read("chatRespond", { runtimeId, requestId, answerJson });
  },
  chatDetail: (runtimeId, entryId, expectedRevision) =>
    read<ChatDetailWire>("chatDetail", {
      runtimeId,
      entryId,
      expectedRevision: expectedRevision ?? null,
    }).then(resolveChatDetail),
  chatClose: async (runtimeId) => {
    await read("chatClose", { runtimeId });
  },
  onChatChanged: async (onChange) => listenToChats(onChange),
  onDataChanged: async (onChange) => {
    const stream = connect(onChange);
    current = stream;
    await stream.listening;
    return () => {
      if (current === stream) current = undefined;
      stream.stop();
    };
  },
};
