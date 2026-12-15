// The browser has no Tauri shell. These fixed native answers contain no engine or chat rules.
import type { Api } from "./api";

type NativeMethod =
  | "launchLibraryDocument"
  | "openDataFolder"
  | "openMarkdown"
  | "backgroundArchiveSettings"
  | "openLoginItems"
  | "setBackgroundArchive"
  | "appVersion"
  | "setWindowTheme"
  | "updates"
  | "prepareAppUpdate"
  | "onQuitRequested"
  | "quitStatus"
  | "confirmQuit"
  | "cancelQuit"
  | "quitAnyway"
  | "setRecoveryText"
  | "reportUiHealth"
  | "pickDirectory"
  | "copyText"
  | "openExternalUrl"
  | "openPrivacySettings"
  | "onWindowFocused"
  | "telemetrySettings"
  | "setTelemetry"
  | "track"
  | "reportUiLanguage"
  | "revealProject"
  | "revealAgentSkill"
  | "revealTerminalCommand"
  | "diagnostics"
  | "openArtifact"
  | "revealArtifact"
  | "chatRevealFile";
export type NativeStandIn = Pick<Api, NativeMethod>;

declare global {
  interface Window {
    catchNativeStandIn?: Partial<NativeStandIn>;
  }
}

const done = async () => {};
const unsubscribe = async () => () => {};

export const nativeStandIn: NativeStandIn = {
  launchLibraryDocument: done,
  openLoginItems: done,
  openMarkdown: done,
  openDataFolder: done,
  backgroundArchiveSettings: async () => ({
    available: false,
    enabled: false,
    registered: false,
    problem: null,
  }),
  setBackgroundArchive: async () => ({ available: false, enabled: false, registered: false, problem: null }),
  appVersion: async () => null,
  setWindowTheme: done,
  updates: null,
  prepareAppUpdate: async () => null,
  onQuitRequested: unsubscribe,
  quitStatus: async () => ({ kind: "open" }),
  confirmQuit: done,
  cancelQuit: done,
  quitAnyway: done,
  setRecoveryText: done,
  reportUiHealth: done,
  pickDirectory: async () => "/Users/preview/work/billing",
  copyText: done,
  openExternalUrl: async (url) => {
    window.open(url, "_blank", "noopener,noreferrer");
  },
  openPrivacySettings: done,
  onWindowFocused: async (onFocus) => {
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  },
  telemetrySettings: async () => null,
  setTelemetry: async () => null,
  track: done,
  reportUiLanguage: done,
  revealProject: done,
  revealAgentSkill: done,
  revealTerminalCommand: done,
  diagnostics: async () => "Browser native stand-in: no desktop diagnostics",
  openArtifact: done,
  revealArtifact: done,
  chatRevealFile: done,
  ...window.catchNativeStandIn,
};
