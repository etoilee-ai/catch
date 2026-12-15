import type {
  ChatDetailBlock_Serialize as ChatDetailBlock,
  ChatCapability_Serialize as ChatCapability,
  ChatDelta_Serialize as ChatDelta,
  ChatEntry_Serialize as ChatEntry,
  ChatHistory_Serialize as ChatHistory,
  ChatRequest_Serialize as ChatRequest,
  ChatSnapshot_Serialize as ChatSnapshot,
  ChatSteerOutcome,
  ContextText,
  ChatHandoff,
  ChatHandoffText,
  ChatRelay,
  ChatFileScope_Serialize as ChatFileScope,
  ChatFileReferenceKind,
  ChatFileIssue,
  ChatFilePreview_Serialize as ChatFilePreview,
  CliUpdateView_Serialize as CliUpdateView,
  CliUpdateResult_Serialize as CliUpdateResult,
  CliUpdateMethod,
  CliInstallView_Serialize as CliInstallView,
  CliInstallResult_Serialize as CliInstallResult,
} from "@catch/bindings";
import type { ChatDetail } from "./chat-detail";

export type {
  ChatDetail,
  ChatDetailBlock,
  ChatFileScope,
  ChatFileReferenceKind,
  ChatFileIssue,
  ChatFilePreview,
  ChatDelta,
  ChatHandoff,
  ChatHandoffText,
  ChatRelay,
  ChatCapability,
  ChatEntry,
  ChatHistory,
  ChatRequest,
  ChatSnapshot,
  ChatSteerOutcome,
  CliUpdateView,
  CliUpdateResult,
  CliUpdateMethod,
  CliInstallView,
  CliInstallResult,
};

export interface ChatApi {
  chatCliInstallPlan(agent: string): Promise<CliInstallView>;
  chatCliAuthStatus(agent: string): Promise<CliInstallResult>;
  chatInstallCli(agent: string, signIn: boolean): Promise<CliInstallResult>;
  chatCancelCliInstall(agent: string, operation: string): Promise<boolean>;
  chatCliUpdatePlan(agent: string): Promise<CliUpdateView>;
  chatCheckCliUpdate(agent: string): Promise<CliUpdateView>;
  chatUpdateCli(agent: string, planId: string): Promise<CliUpdateResult>;
  chatReferencePreview(
    scope: ChatFileScope,
    entryId: string,
    target: string,
    kind: ChatFileReferenceKind,
  ): Promise<ChatFilePreview>;
  chatRevealFile(agent: string, sessionId: string, runtimeId: string | null, path: string): Promise<void>;
  chatFileHistory(agent: string, sessionId: string, runtimeId: string | null, path: string): Promise<string>;
  chatPrepareHandoff(
    agent: string,
    sessionId: string,
    target: string,
    text: ChatHandoffText,
    workingDirectory: string | null,
  ): Promise<ChatHandoff>;
  chatStartHandoff(id: string): Promise<ChatSnapshot>;
  chatDiscardHandoff(id: string): Promise<void>;
  chatRelays(): Promise<ChatRelay[]>;
  chatCapabilities(): Promise<ChatCapability[]>;
  chatHistory(agent: string, sessionId: string, branchId?: string): Promise<ChatHistory>;
  chatHistoryDetail(
    agent: string,
    sessionId: string,
    entryId: string,
    branchId?: string,
  ): Promise<ChatDetail>;
  /** A history image scaled to its transcript thumbnail; `chatHistoryDetail` reads the original. */
  chatHistoryImage(agent: string, sessionId: string, entryId: string, branchId?: string): Promise<ChatDetail>;
  chatOpen(agent: string, sessionId: string): Promise<ChatSnapshot>;
  chatSnapshot(runtimeId: string): Promise<ChatSnapshot>;
  chatChanges(runtimeId: string, cursor: number | null): Promise<ChatDelta>;
  /** Runtime metadata only; transcripts are fetched for the selected runtime through chatChanges. */
  chatList(): Promise<ChatSnapshot[]>;
  chatPrompt(runtimeId: string, text: string): Promise<void>;
  chatSteer(runtimeId: string, turn: number, text: string): Promise<ChatSteerOutcome>;
  chatCancel(runtimeId: string): Promise<void>;
  chatRespond(runtimeId: string, requestId: string, answerJson: string): Promise<void>;
  chatDetail(runtimeId: string, entryId: string, expectedRevision?: string | null): Promise<ChatDetail>;
  chatClose(runtimeId: string): Promise<void>;
  chatRedact(text: string): Promise<ContextText>;
  chatCopy(text: string): Promise<void>;
  onChatChanged(onChange: () => void): Promise<() => void>;
}
