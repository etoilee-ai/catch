import { commands, events } from "@catch/bindings";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

import { pluginFailure } from "./plugin-errors";
import { getVersion } from "@tauri-apps/api/app";
import { homeDir } from "@tauri-apps/api/path";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

import type { ShellApi } from "./shell-api";
import { updateChannel } from "./updates-tauri";

export const shellApi: ShellApi = {
  libraryConversation: (agent, sessionId) => commands.libraryConversation(agent, sessionId),
  libraryFolders: (project) => commands.libraryFolders(project),
  libraryDocuments: (folder) => commands.libraryDocuments(folder),
  libraryToday: (since) => commands.libraryToday(since),
  libraryBody: (relative) => commands.libraryBody(relative),
  localData: (preview, dir) => commands.localData(preview, dir),
  cleanData: async (all, confirmation) => {
    await commands.cleanData(all, confirmation);
  },
  resumeCollection: async () => {
    await commands.resumeCollection();
  },
  openDataFolder: async (folder) => {
    await commands.openDataFolder(folder);
  },
  markdownGeneration: () => commands.markdownGeneration(),
  setMarkdownGeneration: async (enabled) => {
    await commands.setMarkdownGeneration(enabled);
  },
  markdownLibrary: () => commands.markdownLibrary(),
  moveMarkdownLibrary: (parent) => commands.moveMarkdownLibrary(parent),
  launchLibraryDocument: async (relative, reveal) => {
    await commands.launchLibraryDocument(relative, reveal);
  },
  openMarkdown: async (projectId, agent, sessionId) => {
    await commands.openMarkdown(projectId, agent, sessionId);
  },
  backgroundArchiveSettings: () => commands.backgroundArchiveSettings(),
  openLoginItems: async () => {
    await commands.openLoginItems();
  },
  setBackgroundArchive: (enabled) => commands.setBackgroundArchive(enabled),
  appVersion: getVersion,
  setWindowTheme: (preference) => getCurrentWindow().setTheme(preference === "system" ? null : preference),
  updates: updateChannel,
  prepareAppUpdate: (allowInterrupt) => commands.prepareAppUpdate(allowInterrupt),
  onQuitRequested: (onRequest) => events.quitRequested.listen(() => onRequest()),
  quitStatus: () => commands.quitStatus(),
  confirmQuit: async () => {
    await commands.confirmQuit();
  },
  cancelQuit: () => commands.cancelQuit(),
  quitAnyway: () => commands.quitAnyway(),
  setRecoveryText: (text) => commands.setRecoveryText(text),
  reportUiHealth: (health, page) => commands.reportUiHealth(health, page),
  // Cancelling the picker resolves null; only a failure is rejected.
  pickDirectory: (title) => open({ directory: true, title }).catch(pluginFailure),
  homeDir: () => homeDir(),
  copyText: (text) => writeText(text).catch(pluginFailure),
  openExternalUrl: (url) => openUrl(url).catch(pluginFailure),
  openPrivacySettings: async () => {
    await commands.openPrivacySettings();
  },
  // The window's own event: activating the app does not reliably focus the page inside it.
  onWindowFocused: (onFocus) =>
    getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused) onFocus();
    }),
};
