import { writeText } from "@tauri-apps/plugin-clipboard-manager";

import { pluginFailure } from "./plugin-errors";
import { commands, events } from "@catch/bindings";

import type { ChatApi } from "./chat-api";
import { historyRefresh } from "./history-refresh";
import { resolveChatDetail } from "./chat-detail";

export const chatApi: ChatApi = {
  chatCliInstallPlan: (agent) => commands.chatCliInstallPlan(agent),
  chatCliAuthStatus: (agent) => commands.chatCliAuthStatus(agent),
  chatInstallCli: (agent, signIn) => commands.chatInstallCli(agent, signIn),
  chatCancelCliInstall: (agent, operation) => commands.chatCancelCliInstall(agent, operation),
  chatCliUpdatePlan: (agent) => commands.chatCliUpdatePlan(agent),
  chatCheckCliUpdate: (agent) => commands.chatCheckCliUpdate(agent),
  chatUpdateCli: (agent, planId) => commands.chatUpdateCli(agent, planId),
  chatReferencePreview: (scope, entryId, target, kind) =>
    commands.chatReferencePreview(scope, entryId, target, kind),
  chatRevealFile: async (agent, sessionId, runtimeId, path) => {
    await commands.chatRevealFile(agent, sessionId, runtimeId, path);
  },
  chatFileHistory: (agent, sessionId, runtimeId, path) =>
    commands.chatFileHistory(agent, sessionId, runtimeId, path),
  chatPrepareHandoff: (agent, sessionId, target, text, workingDirectory) =>
    commands.chatPrepareHandoff(agent, sessionId, target, text, workingDirectory),
  chatStartHandoff: (id) => commands.chatStartHandoff(id),
  chatDiscardHandoff: async (id) => {
    await commands.chatDiscardHandoff(id);
  },
  chatRelays: () => commands.chatRelays(),
  chatCapabilities: () => commands.chatCapabilities(),
  chatHistory: historyRefresh(commands.chatHistory),
  chatHistoryDetail: (agent, sessionId, entryId, branchId) =>
    commands.chatHistoryDetail(agent, sessionId, entryId, branchId ?? null).then(resolveChatDetail),
  chatHistoryImage: (agent, sessionId, entryId, branchId) =>
    commands.chatHistoryImage(agent, sessionId, entryId, branchId ?? null).then(resolveChatDetail),
  chatOpen: (agent, sessionId) => commands.chatOpen(agent, sessionId),
  chatSnapshot: (id) => commands.chatSnapshot(id),
  chatChanges: (id, cursor) => commands.chatChanges(id, cursor),
  chatList: () => commands.chatList(),
  chatPrompt: async (id, text) => {
    await commands.chatPrompt(id, text);
  },
  chatSteer: (id, turn, text) => commands.chatSteer(id, turn, text),
  chatCancel: async (id) => {
    await commands.chatCancel(id);
  },
  chatRespond: async (id, request, answer) => {
    await commands.chatRespond(id, request, answer);
  },
  chatDetail: (id, entry, revision) =>
    commands.chatDetail(id, entry, revision ?? null).then(resolveChatDetail),
  chatClose: async (id) => {
    await commands.chatClose(id);
  },
  chatRedact: (text) => commands.chatRedact(text),
  chatCopy: async (text) => {
    const safe = await commands.chatRedact(text);
    await writeText(safe.markdown).catch(pluginFailure);
  },
  onChatChanged: (changed) => events.chatChanged.listen(() => changed()),
};
