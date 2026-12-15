import { commands, events } from "@catch/bindings";

import type { Api } from "./api";
import { chatApi } from "./chat-tauri";
import { shellApi } from "./shell-tauri";
import { telemetryApi } from "./telemetry-tauri";

export const api: Api = {
  ...chatApi,
  ...shellApi,
  ...telemetryApi,
  listAgents: () => commands.listAgents(),
  listProjects: () => commands.listProjects(),
  listSessions: (projectId, agent, archived, limit) =>
    commands.listSessions(projectId, agent, archived, limit),
  hiddenProjects: () => commands.hiddenProjects(),
  changeProject: async (projectId, changes, editReceipt) => {
    await commands.changeProject(projectId, changes, editReceipt ?? null);
  },
  projectChanges: () => commands.projectChanges(),
  mergeProject: async (projectId, into, editReceipt) => {
    await commands.mergeProject(projectId, into, editReceipt ?? null);
  },
  unmergeProject: async (projectId, editReceipt) => {
    await commands.unmergeProject(projectId, editReceipt ?? null);
  },
  placeSession: async (agent, sessionId, projectId, editReceipt) => {
    await commands.placeSession(agent, sessionId, projectId, editReceipt ?? null);
  },
  placedSessions: (projectId) => commands.placedSessions(projectId),
  sessionActivity: (since, until, projectId) => commands.sessionActivity(since, until, projectId),
  searchArtifacts: (query) => commands.searchArtifacts(query),
  searchConversations: (query) => commands.searchConversations(query),
  projectActivity: (starts, end) => commands.projectActivity(starts, end),
  projectPurposes: (projectIds) => commands.projectPurposes(projectIds),
  firstRunDone: () => commands.firstRunDone(),
  finishFirstRun: async () => {
    await commands.finishFirstRun();
  },
  attentionList: () => commands.attentionList(),
  viewChat: async (agent, sessionId) => {
    await commands.viewChat(agent, sessionId);
  },
  ignoreChat: async (agent, sessionId) => {
    await commands.ignoreChat(agent, sessionId);
  },
  revealProject: async (projectId) => {
    await commands.revealProject(projectId);
  },
  folderAccess: () => commands.folderAccess(),
  requestFolderAccess: async (folder) => {
    await commands.requestFolderAccess(folder);
  },
  projectOverview: (projectId) => commands.projectOverview(projectId),
  projectContext: (projectId, language) => commands.projectContext(projectId, language),
  search: (query, bodies = false) => commands.search(query, bodies),
  sessionContext: (agent, sessionId, language) => commands.sessionContext(agent, sessionId, language),
  todayConversations: (since, language) => commands.todayConversations(since, language),
  sourceHealth: () => commands.sourceHealth(),
  sourceLocations: () => commands.sourceLocations(),
  sourceDirectories: () => commands.sourceDirectories(),
  setSourceDirectory: async (agent, directory) => {
    await commands.setSourceDirectory(agent, directory);
  },
  rescanSources: async () => {
    await commands.rescanSources();
  },
  agentSkills: () => commands.agentSkills(),
  installAgentSkill: async (agent) => {
    await commands.installAgentSkill(agent);
  },
  removeAgentSkill: async (agent) => {
    await commands.removeAgentSkill(agent);
  },
  revealAgentSkill: async (agent) => {
    await commands.revealAgentSkill(agent);
  },
  terminalCommand: () => commands.terminalCommand(),
  addTerminalCommand: async () => {
    await commands.addTerminalCommand();
  },
  removeTerminalCommand: async () => {
    await commands.removeTerminalCommand();
  },
  revealTerminalCommand: async () => {
    await commands.revealTerminalCommand();
  },
  diagnostics: () => commands.diagnostics(),
  excludedDirs: () => commands.excludedDirs(),
  conversationsUnder: (dir) => commands.conversationsUnder(dir),
  damagedCopiesKept: () => commands.damagedCopiesKept(),
  excludeDir: (dir) => commands.excludeDir(dir),
  includeDir: async (dir) => {
    await commands.includeDir(dir);
  },
  syncState: () => commands.syncState(),
  syncStall: () => commands.syncStall(),
  watchProblem: () => commands.watchProblem(),
  retrySync: () => commands.retrySync(),
  recoverFromBackups: async () => {
    await commands.recoverFromBackups();
  },
  listArtifacts: (projectId) => commands.listArtifacts(projectId),
  openArtifact: async (path) => {
    await commands.openArtifact(path);
  },
  revealArtifact: async (path) => {
    await commands.revealArtifact(path);
  },
  myPrompts: () => commands.myPrompts(),
  setPromptCommon: async (sentence, common) => {
    await commands.setPromptCommon(sentence, common);
  },
  artifactChanges: (path) => commands.artifactChanges(path),
  artifactHistory: (path) => commands.artifactHistory(path),
  previewArtifact: (path) => commands.previewArtifact(path),
  onDataChanged: (onChange) =>
    events.dataChanged.listen(({ payload }) => onChange(payload.changes, payload.receipts)),
};
