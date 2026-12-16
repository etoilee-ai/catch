import { promptVersion } from "./notes-prompt.ts";
import { validateNotesSource, renderSummary, validateSummary } from "./notes-data.ts";
import type { NotesSource, NotesSummary } from "./notes-data.ts";
import type { NotesGeneration, NotesResult } from "./notes-api.ts";

export type NotesEvidence =
  | { kind: "manual" }
  | {
      kind: "generated";
      baseTag: string;
      sources: NotesSource[];
      summary: NotesSummary;
      generation: NotesGeneration | null;
    };

export function generatedNotes(
  repository: string,
  sha: string,
  version: string,
  baseTag: string,
  sources: NotesSource[],
  result: NotesResult | null,
): { notes: string; evidence: NotesEvidence } {
  validateNotesSource(repository, sha);
  const summary = validateSummary(result?.summary ?? { items: [], excluded: [] }, sources);
  return {
    notes: renderSummary(version, summary),
    evidence: { kind: "generated", baseTag, sources, summary, generation: result?.generation ?? null },
  };
}

export function validateNotesEvidence(
  evidence: NotesEvidence,
  repository: string,
  sha: string,
  version: string,
  notes: string,
): void {
  if (evidence?.kind === "manual") return;
  if (
    evidence?.kind !== "generated" ||
    typeof evidence.baseTag !== "string" ||
    !evidence.baseTag ||
    !Array.isArray(evidence.sources)
  )
    throw new Error("Invalid release inputs notes evidence");
  const seen = new Set<string>();
  for (const source of evidence.sources) {
    if (
      !source ||
      !/^[a-f0-9]{40}$/u.test(source.sha) ||
      seen.has(source.sha) ||
      typeof source.title !== "string" ||
      !Array.isArray(source.prs)
    )
      throw new Error("Invalid release inputs commit evidence");
    seen.add(source.sha);
    for (const pr of source.prs) {
      if (
        !pr ||
        !Number.isSafeInteger(pr.number) ||
        pr.number < 1 ||
        typeof pr.title !== "string" ||
        typeof pr.body !== "string" ||
        pr.url !== `https://github.com/${repository}/pull/${pr.number}`
      )
        throw new Error("Invalid release inputs PR evidence");
    }
  }
  const generation = evidence.generation;
  if (
    evidence.sources.length &&
    (!generation ||
      generation.protocol !== "responses" ||
      !generation.model ||
      !generation.responseModel ||
      !generation.responseId ||
      ![1, 2, promptVersion].includes(generation.promptVersion) ||
      typeof generation.baseUrl !== "string")
  )
    throw new Error("Invalid release inputs generation evidence");
  validateNotesSource(repository, sha);
  // With no source commits there is no model call and hence no recorded prompt version.
  const format = generation?.promptVersion ?? promptVersion;
  const summary = validateSummary(evidence.summary, evidence.sources, format);
  if (notes === renderSummary(version, summary, format)) return;
  // Older sealed runs retain their exact notes, including the former comparison footer.
  if (!generation || format === 1) {
    const expected = renderSummary(version, summary, 1);
    const legacyNotes = `${expected}\n\n[查看完整变更](https://github.com/${repository}/compare/${encodeURIComponent(evidence.baseTag)}...${sha})`;
    if (notes === expected || notes === legacyNotes) return;
  }
  throw new Error("Mismatched release inputs summary, source or version");
}
