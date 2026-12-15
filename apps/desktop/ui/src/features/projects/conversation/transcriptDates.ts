import { localDay } from "../../../lib/dateTime";
import type { TranscriptRow } from "./transcriptRows";

/** Group the projected reading order; an unknown timestamp neither starts nor changes a day. */
export function transcriptDates(rows: TranscriptRow[], timeZone?: string): TranscriptRow[] {
  let previous: string | undefined;
  return rows.map((row) => {
    const at = row.entries.find(
      (entry) => entry.at !== null && Number.isFinite(new Date(entry.at).getTime()),
    )?.at;
    if (at == null) return row;
    const day = localDay(at, timeZone);
    const dayAt = day === previous ? undefined : at;
    previous = day;
    return { ...row, dayAt };
  });
}
