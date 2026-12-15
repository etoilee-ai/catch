// What only the desktop shell answers: the browser stand-ins of preview-native.ts, with the answers
// a test reads or states taken from its data.
import type { Api } from "../../src/api";
import type { ShellApi } from "../../src/api/shell-api";
import type { TelemetryApi } from "../../src/api/telemetry-api";
import { nativeStandIn } from "../../src/api/preview-native";
import type { FakeContext } from "./fakeApi";

type Native = Omit<ShellApi, "updates"> &
  TelemetryApi &
  Pick<
    Api,
    | "revealProject"
    | "revealAgentSkill"
    | "revealTerminalCommand"
    | "diagnostics"
    | "openArtifact"
    | "revealArtifact"
    | "chatRevealFile"
  >;

export function fakeNative({ data, read, takeHook }: FakeContext): Native {
  const { updates: _updates, ...standIn } = nativeStandIn;
  return {
    ...standIn,
    appVersion: async () => data.appVersion ?? null,
    libraryFolders: async () => ({ files: {}, folders: [], projects: [], initial: null }),
    libraryConversation: async () => {
      throw { kind: "failed", message: "No library conversation supplied by this test", retryable: false };
    },
    libraryDocuments: async () => [],
    libraryToday: async () => [],
    libraryBody: async () => "",
    localData: async () => ({
      root: data.home,
      library: null,
      projects: 0,
      sessions: 0,
      files: 0,
      unchanged: 0,
      backups: 0,
      damaged: false,
      paused: false,
      previous_libraries: [],
      unavailable_libraries: [],
      confirmation: null,
      archive_bytes: 0,
      index_bytes: 0,
      markdown_bytes: 0,
      backup_bytes: 0,
      unchanged_bytes: 0,
    }),
    cleanData: async () => {},
    resumeCollection: async () => {},
    markdownGeneration: async () => ({ kind: "current" }),
    setMarkdownGeneration: async () => {},
    markdownLibrary: async () => null,
    moveMarkdownLibrary: async (parent) => parent,
    homeDir: async () => data.home,
    prepareAppUpdate: async () => {
      if (data.updateShutdownFailure !== undefined) throw data.updateShutdownFailure;
      return null;
    },
    quitStatus: async () => data.quitStatus ?? { kind: "open" },
    pickDirectory: async () => data.pickedDirectory ?? null,
    copyText: async (text) => {
      if (data.copyFailure !== undefined) throw data.copyFailure;
      data.clipboard?.push(text);
    },
    diagnostics: () => read(() => data.diagnostics ?? ""),
    telemetrySettings: () => read(() => data.telemetry ?? null),
    // Answers the settings as the test left them; `afterWrite` states what the switch changed.
    setTelemetry: async () => {
      const hook = takeHook();
      if (data.writeFailure !== undefined) throw data.writeFailure;
      hook?.();
      return data.telemetry ?? null;
    },
    track: async (event) => {
      data.tracked?.push(event);
    },
  };
}
