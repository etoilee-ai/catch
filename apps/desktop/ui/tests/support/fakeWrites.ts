// The fake's writes: each is recorded, announces `{ edits: true }` with its receipt and changes
// nothing in `data`. A test that needs the engine's next answers states them with `afterWrite`.
import type { Api } from "../../src/api";
import type { FakeContext } from "./fakeApi";

type Writes = Pick<
  Api,
  | "changeProject"
  | "mergeProject"
  | "unmergeProject"
  | "placeSession"
  | "finishFirstRun"
  | "viewChat"
  | "ignoreChat"
  | "requestFolderAccess"
  | "setSourceDirectory"
  | "excludeDir"
  | "includeDir"
  | "setPromptCommon"
  | "rescanSources"
  | "installAgentSkill"
  | "removeAgentSkill"
  | "addTerminalCommand"
  | "removeTerminalCommand"
  | "retrySync"
  | "recoverFromBackups"
>;

const done = () => undefined;

export function fakeWrites({ data, write }: FakeContext): Writes {
  return {
    changeProject: (_projectId, _changes, receipt) => write(done, receipt),
    mergeProject: (_projectId, _into, receipt) => write(done, receipt),
    unmergeProject: (_projectId, receipt) => write(done, receipt),
    placeSession: (_agent, _sessionId, _projectId, receipt) => write(done, receipt),
    finishFirstRun: () => write(done),
    viewChat: () => write(done),
    ignoreChat: () => write(done),
    requestFolderAccess: () => write(done),
    setSourceDirectory: () => write(done),
    excludeDir: (dir) =>
      write(() => {
        const excluded = data.excluded?.[dir];
        // The stored directory and the count are the engine's; the test states them.
        if (excluded === undefined) throw new Error(`FakeData.excluded states no answer for ${dir}`);
        return excluded;
      }),
    includeDir: () => write(done),
    setPromptCommon: () => write(done),
    // The shell starts a sync and answers; what the sync finds is announced when the test says so.
    rescanSources: async () => {},
    // The Skill is a file in the agent's folder, not stored data, so nothing is announced; a test
    // states what the page reads next in `data.agentSkills`, or a failure as an override.
    installAgentSkill: async () => {},
    removeAgentSkill: async () => {},
    // So is the command on `PATH`: a test states what the page reads next in `data.terminalCommand`.
    addTerminalCommand: async () => {},
    removeTerminalCommand: async () => {},
    retrySync: async () => {},
    recoverFromBackups: async () => {},
  };
}
