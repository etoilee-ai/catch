import type { ChatEntry } from "../../../api";
import { writeNotice } from "./transcriptRows";

/**
 * Headers mark maximal adjacent tool sequences; entries keep their original parent and identity.
 * A file-write record is a tool's own result, so it belongs to the batch instead of breaking it.
 */
export function workBatchStarts(entries: readonly ChatEntry[]): Map<string, ChatEntry[]> {
  const starts = new Map<string, ChatEntry[]>();
  let batch: ChatEntry[] | undefined;
  for (const entry of entries) {
    if (entry.kind !== "tool" && !writeNotice(entry)) {
      batch = undefined;
      continue;
    }
    if (!batch) {
      batch = [];
      starts.set(entry.id, batch);
    }
    batch.push(entry);
  }
  return starts;
}
