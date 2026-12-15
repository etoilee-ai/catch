import type { QueryClient } from "@tanstack/react-query";
import type { ChatEntry, ChatHistory } from "../../../api";
import { chatKeys } from "../../../queries/chat";
import type { FileScope } from "./FileActions";

/** A new record position needs a new row/query, not another read of the stale detail ID. */
export async function refreshImageHistory(client: QueryClient, files: FileScope, entry: ChatEntry) {
  const key = chatKeys.history(files.agent, files.sessionId, files.branchId);
  await client.refetchQueries({ queryKey: key, exact: true, type: "active" }, { cancelRefetch: false });
  const history = client.getQueryState<ChatHistory>(key);
  return (
    history?.status === "success" &&
    history.data?.entries.some(
      (row) => row.id === entry.id && row.detail_bytes === entry.detail_bytes && row.unavailable_bytes === 0,
    )
  );
}
