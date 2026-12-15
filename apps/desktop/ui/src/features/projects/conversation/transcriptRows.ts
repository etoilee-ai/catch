import { localDay } from "../../../lib/dateTime";
import type { Artifact, ChatEntry } from "../../../api";

export type TranscriptMode = "all" | "compact" | "mine";

export interface TranscriptRow {
  id: string;
  dayAt?: number;
  entries: ChatEntry[];
  images?: ChatEntry[];
  entryImages?: ReadonlyMap<string, ChatEntry[]>;
  artifacts: Artifact[];
  toolRun?: true;
  review?: Pick<ChatEntry, "id" | "detail_revision">[];
}

// Text the user did not write still starts the agent's work: a handoff's context or an automated task.
const startsTurn = (entry: ChatEntry) =>
  (entry.kind === "user" || entry.kind === "context" || entry.kind === "task") &&
  !entry.id.startsWith("steer-");
/** The record that the agent wrote a file; the turn's changes and artifact cards already show it. */
export const writeNotice = (entry: ChatEntry) => entry.kind === "notice" && entry.paths.length > 0;
const finalReply = (entry: ChatEntry) => entry.kind === "assistant" && entry.reply_stage === "final";
const completedTool = (entry: ChatEntry) =>
  entry.kind === "tool" && ["completed", "succeeded", "success"].includes(entry.status);

/**
 * A failure the agent moved past belongs to the work: a later tool in the same turn completed.
 * Until then, and when the turn ends on it, the failure stays visible on its own.
 */
function recoveredFailures(entries: ChatEntry[]): Set<string> {
  const recovered = new Set<string>();
  let failed: string[] = [];
  for (const entry of entries) {
    // A final reply closes a turn even where no prompt was recorded.
    if (startsTurn(entry) || finalReply(entry)) failed = [];
    else if (entry.kind === "tool" && entry.status === "failed") failed.push(entry.id);
    else if (completedTool(entry)) {
      for (const id of failed) recovered.add(id);
      failed = [];
    }
  }
  return recovered;
}

function mayHaveDiff(entry: ChatEntry): boolean {
  return (
    entry.kind === "tool" &&
    entry.status !== "failed" &&
    entry.detail_bytes > 0 &&
    entry.unavailable_bytes === 0 &&
    entry.has_file_diff === true
  );
}

/**
 * A confirmed final reply folds preceding progress. During live work, only explicitly interim
 * replies before the latest progress are folded; unclassified words keep their reading position.
 */
function interludes(entries: ChatEntry[], ongoing: boolean): Set<string> {
  const hidden = new Set<string>();
  let start = -1;
  const finish = (end: number) => {
    if (start === -1) return;
    let reply = end - 1;
    while (reply > start) {
      const entry = entries[reply]!;
      // Attachments and file-write facts can follow the reply that produced them.
      if (entry.kind !== "image" && !writeNotice(entry)) break;
      reply--;
    }
    const final = entries[reply];
    if (reply <= start || final?.kind !== "assistant" || final.reply_stage !== "final" || !final.text.trim())
      return;
    for (let index = start + 1; index < reply; index++) {
      const entry = entries[index]!;
      if ((entry.kind === "assistant" && entry.reply_stage !== "final") || entry.kind === "thought")
        hidden.add(entry.id);
    }
  };
  entries.forEach((entry, index) => {
    if (!startsTurn(entry)) return;
    finish(index);
    start = index;
  });
  if (!ongoing) finish(entries.length);
  else if (start !== -1) {
    let latest = entries.length - 1;
    while (latest > start && entries[latest]!.kind !== "assistant") latest--;
    for (let index = start + 1; index < latest; index++) {
      const entry = entries[index]!;
      if (entry.kind === "assistant" && entry.reply_stage === "interim") hidden.add(entry.id);
    }
  }
  return hidden;
}

/**
 * Before the first recorded start (a forked subagent copies its parent's history without the
 * prompts), the agent's own final reply still closes a turn. Entries up to such a reply can fold;
 * of the words, only replies the record marks interim, and thoughts. What no final reply closes stays
 * in recorded order.
 */
function unprompted(entries: ChatEntry[], hidden: Set<string>): Set<string> {
  const settled = new Set<string>();
  const first = entries.findIndex(startsTurn);
  const end = first === -1 ? entries.length : first;
  let from = 0;
  for (let index = 0; index < end; index++) {
    const reply = entries[index]!;
    if (reply.kind !== "assistant" || reply.reply_stage !== "final") continue;
    for (const entry of entries.slice(from, index)) {
      settled.add(entry.id);
      if ((entry.kind === "assistant" && entry.reply_stage === "interim") || entry.kind === "thought")
        hidden.add(entry.id);
    }
    from = index + 1;
  }
  return settled;
}

export function projectTranscript(
  entries: ChatEntry[],
  artifacts: Artifact[],
  mode: TranscriptMode,
  ongoing: boolean,
  reveal?: string,
  openedTools?: ReadonlySet<string>,
  openedRuns?: ReadonlySet<string>,
  artifactPath?: string,
  timeZone?: string,
): TranscriptRow[] {
  const mine = mode === "mine";
  const compact = mode === "compact";
  const hidden = compact ? interludes(entries, ongoing) : new Set<string>();
  const settled = compact ? unprompted(entries, hidden) : new Set<string>();
  const recovered = compact ? recoveredFailures(entries) : new Set<string>();
  if (reveal) hidden.delete(reveal);
  const byId = new Map(entries.map((entry, index) => [entry.id, index]));
  const images = new Map<string, ChatEntry[]>();
  const embedded = new Map<number, number>();
  entries.forEach((entry, index) => {
    if (entry.kind !== "image" || !entry.image) return;
    const id = entry.image.tool_id ?? entry.image.message_id;
    if (!id) return;
    const ownerIndex = byId.get(id);
    const owner = ownerIndex === undefined ? undefined : entries[ownerIndex];
    if (ownerIndex === undefined || !owner || hidden.has(id)) return;
    if (owner.kind !== (entry.image.tool_id ? "tool" : entry.image.sender)) return;
    const attachments = images.get(id) ?? [];
    attachments.push(entry);
    images.set(id, attachments);
    embedded.set(index, ownerIndex);
  });

  const cards = new Map<number, Artifact[]>();
  for (const artifact of artifacts) {
    if (!mine || artifact.path === artifactPath) {
      const origin = cardIndex(entries, artifact);
      const index = embedded.get(origin) ?? origin;
      const written = cards.get(index) ?? [];
      written.push(artifact);
      cards.set(index, written);
    }
  }

  const rows: TranscriptRow[] = [];
  let turn: { id: string; tools: NonNullable<TranscriptRow["review"]> } | undefined;
  let run: TranscriptRow | undefined;
  let runDay: string | undefined;
  // Writes right after a final reply stay beside it, like the reply's attachments.
  let replied = false;
  const closeTurn = () => {
    if (turn?.tools.length)
      rows.push({ id: `review:${turn.id}`, entries: [], artifacts: [], review: turn.tools });
  };
  entries.forEach((entry, index) => {
    if (embedded.has(index)) return;
    if (
      mine &&
      entry.id !== reveal &&
      !cards.has(index) &&
      entry.kind !== "user" &&
      !(entry.kind === "image" && entry.image?.sender === "user")
    )
      return;
    if (finalReply(entry)) replied = true;
    else if (!writeNotice(entry) && entry.kind !== "image") replied = false;
    if (!mine && startsTurn(entry)) {
      closeTurn();
      turn = { id: entry.id, tools: [] };
    }
    if (turn && mayHaveDiff(entry)) turn.tools.push({ id: entry.id, detail_revision: entry.detail_revision });
    const written = cards.get(index) ?? [];
    if (
      compact &&
      (turn || settled.has(entry.id)) &&
      entry.id !== reveal &&
      !openedTools?.has(entry.id) &&
      (completedTool(entry) ||
        recovered.has(entry.id) ||
        hidden.has(entry.id) ||
        (writeNotice(entry) && !replied))
    ) {
      // A turn's work reads as one log; cards it wrote follow the log, and visible events keep
      // their positions between logs. Open groups keep their DOM identity as earlier progress
      // folds into them. Two open anchors retain separate groups so neither reader loses its
      // expanded details or focused control.
      const day =
        entry.at === null || !Number.isFinite(new Date(entry.at).getTime())
          ? undefined
          : localDay(entry.at, timeZone);
      if (day !== undefined && runDay !== undefined && day !== runDay) run = undefined;
      runDay = day ?? runDay;
      const opened = openedRuns?.has(entry.id);
      if (!run || (opened && openedRuns?.has(run.id))) {
        run = { id: entry.id, entries: [], artifacts: [], toolRun: true, entryImages: images };
        rows.push(run);
      } else if (opened) run.id = entry.id;
      run.entries.push(entry);
      const attachments = images.get(entry.id);
      if (attachments) {
        run.images ??= [];
        run.images.push(...attachments);
      }
      run.artifacts.push(...written);
      return;
    }
    if (!hidden.has(entry.id)) {
      run = undefined;
      rows.push({
        id: entry.id,
        entries: [entry],
        images: images.get(entry.id),
        artifacts: written,
      });
    } else if (written.length > 0) {
      run = undefined;
      rows.push({ id: entry.id, entries: [], artifacts: written });
    }
  });
  if (!ongoing) closeTurn();
  return artifactPath ? separateSourceCards(rows, artifactPath) : rows;
}

export const artifactRowId = (path: string) => `artifact:${path}`;

/** A card after a long reply needs its own measured row to scroll fully into view. */
function separateSourceCards(rows: TranscriptRow[], path: string): TranscriptRow[] {
  return rows.flatMap((row) => {
    if (!row.artifacts.some((artifact) => artifact.path === path)) return [row];
    const body = row.entries.length || row.images?.length || row.review ? [{ ...row, artifacts: [] }] : [];
    return [
      ...body,
      ...row.artifacts.map((artifact) => ({
        id: artifactRowId(artifact.path),
        entries: [],
        artifacts: [artifact],
      })),
    ];
  });
}

/** A removed row belongs to the turn before it. Before the first turn starts, use the next one. */
export function transcriptAnchor(before: TranscriptRow[], after: TranscriptRow[], index: number): number {
  const current = before[index];
  if (!current) return -1;
  const matching = after.findIndex(
    (row) =>
      row.id === current.id ||
      row.entries.some((entry) => entry.id === current.id) ||
      row.images?.some((entry) => entry.id === current.id),
  );
  if (matching !== -1) return matching;
  const positions = new Map(after.map((row, position) => [row.id, position]));
  for (let offset = index; offset >= 0; offset--) {
    const candidate = before[offset]!;
    if (candidate.entries.some(startsTurn) && positions.has(candidate.id))
      return positions.get(candidate.id)!;
  }
  return after.findIndex((row) => row.entries.some(startsTurn));
}

/** Put the card at the recorded write, or at the last mention when no write time locates it. */
function cardIndex(entries: ChatEntry[], artifact: Artifact): number {
  const mentions = entries.flatMap((entry, index) => (entry.paths.includes(artifact.path) ? [index] : []));
  const written = artifact.written_at;
  if (written !== null) {
    const timed = mentions.filter((index) => entries[index]!.at !== null);
    const atWrite = timed.find((index) => entries[index]!.at! >= written);
    if (atWrite !== undefined) return atWrite;
    if (timed.length > 0) return timed.at(-1)!;
  }
  const lastMention = mentions.at(-1);
  if (lastMention !== undefined) return lastMention;
  let index = entries.length - 1;
  while (index >= 0 && entries[index]?.kind === "image") index--;
  return index === -1 ? entries.length - 1 : index;
}

/** Use the same record and attachment owner as the artifact card's placement. */
export function artifactEntryId(entries: ChatEntry[], artifact: Artifact): string | undefined {
  const entry = entries[cardIndex(entries, artifact)];
  const image = entry?.kind === "image" ? entry.image : undefined;
  const ownerId = image?.tool_id ?? image?.message_id;
  const owner = ownerId ? entries.find((each) => each.id === ownerId) : undefined;
  return owner && owner.kind === (image?.tool_id ? "tool" : image?.sender) ? owner.id : entry?.id;
}
