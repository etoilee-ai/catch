// The fake's native chat: histories by agent and session id, runtimes by id, each as the test gives
// it. Actions are recorded and announce `ChatChanged`; no turn moves on its own. A test states the
// next snapshot with `afterWrite` (engine-answers.ts), as catch-chat would answer it.
import type { CommandError } from "../../src/api";
import type { ChatApi, ChatEntry, ChatHistory, ChatSnapshot } from "../../src/api/chat-api";
import type { FakeContext } from "./fakeApi";
import { answerOf, type FakeData } from "./fakeData";
import { chatDetail } from "./chatDetail";

const done = () => undefined;

function refuse(error: CommandError): never {
  throw error;
}

/** The history the test gave; a conversation it gave none for has no entries yet. */
function historyOf(data: FakeData, agent: string, sessionId: string, branchId?: string): ChatHistory {
  if (branchId) {
    const branch = data.branchHistories?.find(
      (each) => each.agent === agent && each.session_id === sessionId && each.branchId === branchId,
    );
    return branch ?? refuse({ kind: "history", reason: { code: "branch_detached" } });
  }
  const found = data.histories?.find((each) => each.agent === agent && each.session_id === sessionId);
  if (found) return found;
  const session = data.sessions.find((each) => each.agent === agent && each.session_id === sessionId);
  return {
    agent,
    session_id: sessionId,
    cwd: session?.cwd ?? null,
    source_available: true,
    entries: [],
    notice: null,
  };
}

/** The detail of `entry` as the shell projects it, from its text or the image the test gave. */
function detailOf(data: FakeData, entry: ChatEntry | undefined, missing: CommandError) {
  if (entry === undefined) refuse(missing);
  return chatDetail(
    entry.kind === "image" ? (data.imageDetails?.[entry.id] ?? entry.text) : entry.text,
    entry,
  );
}

function previewOf(data: FakeData): ChatApi["chatReferencePreview"] {
  return async (scope, entryId, target, kind) => {
    const found = data.referencePreviews?.find(
      (each) =>
        each.scope.agent === scope.agent &&
        each.scope.session_id === scope.session_id &&
        each.scope.runtime_id === scope.runtime_id &&
        each.scope.branch_id === scope.branch_id &&
        each.scope.cwd === scope.cwd &&
        each.entryId === entryId &&
        each.target === target &&
        each.kind === kind,
    );
    if (found === undefined) refuse({ kind: "chat_reference", reason: { code: "reference_changed" } });
    if ("code" in found.result) refuse({ kind: "chat_reference", reason: found.result });
    return found.result;
  };
}

export function fakeChat({
  data,
  chatAction,
  onChatChanged,
  takeHook,
}: FakeContext): Omit<ChatApi, "chatRevealFile"> {
  const failed = () => {
    if (data.chatFailure !== undefined) throw new Error(data.chatFailure);
  };
  const runtime = (id: string): ChatSnapshot => {
    failed();
    const found = data.runtimes?.find((each) => each.runtime_id === id);
    return found ?? refuse({ kind: "chat_issue", reason: { code: "runtime_closed" } });
  };
  const history = async (agent: string, sessionId: string, branchId?: string) => {
    failed();
    return historyOf(data, agent, sessionId, branchId);
  };
  const historyDetail = async (agent: string, sessionId: string, entryId: string, branchId?: string) => {
    const { entries } = await history(agent, sessionId, branchId);
    const entry = entries.find((each) => each.id === entryId);
    return detailOf(data, entry, { kind: "history", reason: { code: "output_changed" } });
  };
  const updatePlan: ChatApi["chatCliUpdatePlan"] = async (agent) =>
    answerOf(
      data.cliUpdatePlan ?? {
        blocked: null,
        automatic: false,
        reason: "unsupported",
        commands: [],
        plan_id: null,
      },
      [agent],
    );
  return {
    chatCliInstallPlan: async (agent) =>
      answerOf(
        data.cliInstallPlan ?? {
          blocked: null,
          action: "unsupported",
          publisher: null,
          source: null,
          location: null,
          phase: null,
          operation: null,
          detail: null,
          plan_id: null,
        },
        [agent],
      ),
    chatCliAuthStatus: async () => ({ failure: null, authentication: "required", detail: null }),
    chatInstallCli: async (agent, signIn) =>
      answerOf(
        data.cliInstallResult ?? {
          failure: "plan_changed",
          authentication: null,
          detail: null,
        },
        [agent, signIn],
      ),
    chatCancelCliInstall: async () => false,
    chatCliUpdatePlan: updatePlan,
    chatCheckCliUpdate: updatePlan,
    chatUpdateCli: async (agent, planId) =>
      answerOf(data.cliUpdateResult ?? { failure: "manual_required", detail: null }, [agent, planId]),
    chatReferencePreview: previewOf(data),
    chatFileHistory: async (_agent, _sessionId, _runtimeId, path) => data.fileHistory?.[path] ?? "",
    chatPrepareHandoff: async (...args) => {
      failed();
      if (data.handoff === undefined) throw new Error("FakeData.handoff states no hand-off preview");
      return answerOf(data.handoff, args);
    },
    chatStartHandoff: (id) =>
      chatAction(() => {
        if (data.handoffStart === undefined) throw new Error("FakeData.handoffStart states no snapshot");
        return answerOf(data.handoffStart, [id]);
      }),
    chatDiscardHandoff: async () => {},
    chatRelays: async () => data.relays ?? [],
    chatCapabilities: async () =>
      data.capabilities ??
      data.agents.map(({ id }) => ({
        agent: id,
        available: true,
        reason: null,
        setup_issue: null,
        shutdown: null,
      })),
    chatHistory: history,
    chatHistoryDetail: historyDetail,
    chatHistoryImage: historyDetail,
    chatOpen: async (agent, sessionId) => {
      const hook = takeHook();
      failed();
      hook?.();
      const found = data.runtimes?.find((each) => each.agent === agent && each.session_id === sessionId);
      if (found !== undefined) return found;
      throw data.chatOpenFailure ?? new Error(`FakeData.runtimes has no runtime for ${agent} ${sessionId}`);
    },
    chatSnapshot: async (id) => runtime(id),
    // A copy, as each IPC reply is a new value the app may keep beside the next one.
    chatChanges: async (id, cursor) => {
      const view = runtime(id);
      const replies = data.changeReplies?.[id];
      if (replies === undefined)
        return { cursor: view.turn, reset: true, snapshot: structuredClone(view), changes: [] };
      const reply = replies.find((each) => each.cursor === cursor);
      if (reply === undefined) throw new Error(`FakeData.changeReplies has no reply for ${id} at ${cursor}`);
      return structuredClone(reply.delta);
    },
    chatList: async () => {
      failed();
      return data.runtimes ?? [];
    },
    chatPrompt: () => chatAction(done),
    chatSteer: (...args) => chatAction(() => answerOf(data.steer ?? { kind: "injected" }, args)),
    chatCancel: () => chatAction(done),
    chatRespond: () => chatAction(done),
    chatClose: () => chatAction(done),
    chatDetail: async (id, entryId) => {
      const entry = runtime(id).entries.find((each) => each.id === entryId);
      return detailOf(data, entry, { kind: "chat_detail_changed" });
    },
    chatRedact: async (text) => answerOf(data.redacted ?? { markdown: text, masked: 0 }, [text]),
    chatCopy: async () => failed(),
    onChatChanged,
  };
}
