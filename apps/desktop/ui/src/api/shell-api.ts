import type {
  BackgroundArchiveSettings_Serialize as BackgroundArchiveSettings,
  LibraryFolders_Serialize,
  MarkdownGeneration,
  LocalData_Serialize,
  DataFolder,
  DataPreview,
  QuitStatus,
  RecoveryText,
  UiHealth,
  UiPage,
} from "@catch/bindings";

import type { ThemePreference } from "../lib/theme-preference";
import type { UpdateChannel } from "./updates";

/** Window, operating system and app lifecycle actions the UI can call. */
export interface ShellApi {
  libraryConversation(agent: string, sessionId: string): Promise<[project: string, relative: string]>;
  libraryFolders(project: string | null): Promise<LibraryFolders_Serialize>;
  libraryDocuments(folder: string): Promise<string[]>;
  libraryToday(since: number): Promise<[string, string[]][]>;
  libraryBody(relative: string): Promise<string>;
  localData(preview: DataPreview, dir: string | null): Promise<LocalData_Serialize>;
  cleanData(all: boolean, confirmation: string): Promise<void>;
  resumeCollection(): Promise<void>;
  openDataFolder(folder: DataFolder): Promise<void>;
  markdownGeneration(): Promise<MarkdownGeneration>;
  setMarkdownGeneration(enabled: boolean): Promise<void>;
  markdownLibrary(): Promise<string | null>;
  moveMarkdownLibrary(parent: string): Promise<string>;
  launchLibraryDocument(relative: string, reveal: boolean): Promise<void>;
  openMarkdown(projectId: string | null, agent: string | null, sessionId: string | null): Promise<void>;
  backgroundArchiveSettings(): Promise<BackgroundArchiveSettings>;
  openLoginItems(): Promise<void>;
  setBackgroundArchive(enabled: boolean): Promise<BackgroundArchiveSettings>;
  appVersion(): Promise<string | null>;
  setWindowTheme(preference: ThemePreference): Promise<void>;
  updates: UpdateChannel | null;
  /** Returns a conversation count when consent is needed; null after confirmed shutdown. */
  prepareAppUpdate(allowInterrupt: boolean): Promise<number | null>;
  /**
   * Calls `onRequest` when the user asked to quit and the shell needs the window: to ask before
   * interrupting conversations, or to say that stopping failed. Resolves to an unsubscribe function.
   */
  onQuitRequested(onRequest: () => void): Promise<() => void>;
  /** What to show about quitting; reading the question tells the shell the window shows it. */
  quitStatus(): Promise<QuitStatus>;
  /** Stops conversations and sync, then quits; rejects with the reason when stopping fails. */
  confirmQuit(): Promise<void>;
  cancelQuit(): Promise<void>;
  /** After stopping failed: quits without confirming that the agents exited. */
  quitAnyway(): Promise<void>;
  /** The words of the native dialog the shell shows when the page keeps ending, in the UI's language. */
  setRecoveryText(text: RecoveryText): Promise<void>;
  /** Fixed renderer health codes, and a render failure's page; never messages or content. */
  reportUiHealth(health: UiHealth, page: UiPage | null): Promise<void>;
  /** Asks the user for a directory in the system's dialog titled `title`; `null` when they cancel. */
  pickDirectory(title: string): Promise<string | null>;
  /** The user's home directory, which paths are written from as `~` where that is the custom. */
  homeDir(): Promise<string>;
  /** Puts `text` on the system clipboard. Catch only ever writes the clipboard, never reads it. */
  copyText(text: string): Promise<void>;
  openExternalUrl(url: string): Promise<void>;
  /** Opens System Settings where the user lets apps into the folders macOS protects (ADR-0011). */
  openPrivacySettings(): Promise<void>;
  /**
   * Calls `onFocus` whenever Catch's window becomes the active one again, such as when the user
   * comes back from System Settings. Resolves to an unsubscribe function.
   */
  onWindowFocused(onFocus: () => void): Promise<() => void>;
}
