import type { Api } from "../../../api";

type DetailApi = Pick<Api, "chatDetail" | "chatHistoryDetail">;
export interface ConversationScope {
  agent: string;
  sessionId: string;
  runtimeId?: string;
  branchId?: string;
}

export function conversationDetailReader(api: DetailApi, scope: ConversationScope) {
  return (entryId: string, expectedRevision?: string) =>
    readConversationDetail(api, scope, entryId, expectedRevision);
}

/** A single detail reader serves tool output, copy, images and turn review. */
export function readConversationDetail(
  api: DetailApi,
  scope: ConversationScope,
  entryId: string,
  expectedRevision?: string,
) {
  if (scope.runtimeId && !entryId.startsWith("source/"))
    return api.chatDetail(scope.runtimeId, entryId, expectedRevision);
  return scope.branchId
    ? api.chatHistoryDetail(scope.agent, scope.sessionId, entryId, scope.branchId)
    : api.chatHistoryDetail(scope.agent, scope.sessionId, entryId);
}
