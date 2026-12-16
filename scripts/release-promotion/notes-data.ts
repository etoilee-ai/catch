import { promptVersion } from "./notes-prompt.ts";

// Keep model claims auditable against the exact data sent for this release.
export interface NotesPr {
  number: number;
  title: string;
  body: string;
  url: string;
}
export interface NotesSource {
  sha: string;
  title: string;
  prs: NotesPr[];
}
export interface NotesSummary {
  // Sealed v1 summaries lack titles. Both v1 and v2 lack translations.
  items: { title?: string; text: string; titleEn?: string; textEn?: string; commits: string[] }[];
  excluded: { sha: string; reason: string }[];
}
export type Execute = (command: string, args: string[]) => Promise<string>;

export function validateNotesSource(repository: string, sha: string): void {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !/^[a-f0-9]{40}$/u.test(sha))
    throw new Error("Invalid release notes source");
}

export async function collectNotesSources(
  repository: string,
  baseTag: string,
  sha: string,
  execute: Execute,
): Promise<NotesSource[]> {
  validateNotesSource(repository, sha);
  await execute("git", ["merge-base", "--is-ancestor", baseTag, sha]);
  const log = await execute("git", ["log", "--reverse", "--format=%H%x09%s", `${baseTag}..${sha}`]);
  const sources: NotesSource[] = [];
  for (const line of log.split("\n").filter(Boolean)) {
    const tab = line.indexOf("\t");
    const commit = line.slice(0, tab);
    if (tab < 0 || !/^[a-f0-9]{40}$/u.test(commit)) throw new Error("Invalid release commit log");
    const pages = JSON.parse(
      await execute("gh", [
        "api",
        "--paginate",
        "--slurp",
        `repos/${repository}/commits/${commit}/pulls?per_page=100`,
      ]),
    ) as {
      number: number;
      title: string;
      body: string | null;
      html_url: string;
      merged_at: string | null;
    }[][];
    if (!Array.isArray(pages) || pages.some((page) => !Array.isArray(page)))
      throw new Error("Invalid release PR pages");
    const prs = pages
      .flat()
      .filter((pr) => pr.merged_at != null)
      .map((pr) => ({
        number: pr.number,
        title: pr.title,
        body: pr.body ?? "",
        url: pr.html_url,
      }));
    if (
      !Array.isArray(prs) ||
      prs.some(
        (pr) =>
          !Number.isSafeInteger(pr.number) ||
          pr.number < 1 ||
          typeof pr.title !== "string" ||
          typeof pr.body !== "string" ||
          pr.url !== `https://github.com/${repository}/pull/${pr.number}`,
      )
    )
      throw new Error("Invalid release PR evidence");
    sources.push({ sha: commit, title: line.slice(tab + 1), prs });
  }
  return sources;
}

function validLine(value: unknown, max: number, language: "zh" | "en" = "zh"): value is string {
  return (
    typeof value === "string" &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= max &&
    (language === "zh"
      ? /\p{Script=Han}/u.test(value)
      : /[a-z]/iu.test(value) && !/\p{Script=Han}/u.test(value)) &&
    !/\p{Cc}|https?:/u.test(value) &&
    !["<", ">", "[", "]"].some((character) => value.includes(character))
  );
}

export function validateSummary(
  value: unknown,
  sources: NotesSource[],
  format: number = promptVersion,
): NotesSummary {
  const summary = value as NotesSummary | null;
  const fail = () => {
    throw new Error(
      "Invalid release notes summary: require localized titles/text without links, known sources and complete coverage",
    );
  };
  if (
    !summary ||
    !Array.isArray(summary.items) ||
    summary.items.length > 8 ||
    !Array.isArray(summary.excluded)
  )
    return fail();
  const remaining = new Set(sources.map((source) => source.sha));
  const consume = (sha: unknown) => {
    if (typeof sha !== "string" || !remaining.delete(sha)) fail();
  };
  for (const item of summary.items) {
    if (!item || !validLine(item.text, 160) || !Array.isArray(item.commits) || !item.commits.length)
      return fail();
    if (
      format === 1
        ? item.title !== undefined
        : !validLine(item.title, 24) ||
          item.title.length + item.text.length > 160 ||
          hasAutoLink(item.title) ||
          hasAutoLink(item.text)
    )
      return fail();
    if (
      format >= 3 &&
      (!validLine(item.titleEn, 60, "en") ||
        !validLine(item.textEn, 320, "en") ||
        item.titleEn.length + item.textEn.length > 320 ||
        hasAutoLink(item.titleEn) ||
        hasAutoLink(item.textEn))
    )
      return fail();
    for (const sha of item.commits) consume(sha);
  }
  for (const excluded of summary.excluded) {
    if (!excluded || !validLine(excluded.reason, 160)) return fail();
    consume(excluded.sha);
  }
  if (remaining.size) return fail();
  return summary;
}

export function renderSummary(
  version: string,
  summary: NotesSummary,
  format: number = promptVersion,
): string {
  const changes = summary.items.length
    ? summary.items
        .map((item) =>
          item.title === undefined
            ? `- ${item.text}`
            : `- **${escapeInline(item.title)}**：${escapeInline(item.text)}`,
        )
        .join("\n")
    : "本次没有面向用户的功能变更。";
  if (format < 3) return `## ${version}\n\n${changes}`;
  const english = summary.items.length
    ? summary.items
        .map(({ titleEn, textEn }) => {
          if (!titleEn || !textEn) throw new Error("Missing English release notes");
          return `- **${escapeInline(titleEn)}**: ${escapeInline(textEn)}`;
        })
        .join("\n")
    : "No user-facing changes in this release.";
  return `## ${version}\n\n### 简体中文\n\n${changes}\n\n### English\n\n${english}`;
}

function escapeInline(text: string): string {
  // All ASCII punctuation is escapable Markdown, including strikethrough and character entities.
  return text.replace(/[\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u007e]/gu, "\\$&");
}

function hasAutoLink(text: string): boolean {
  // GFM can linkify escaped punctuation too; generated data must obey the no-URLs contract.
  return /https?:|www\.|[^\s@]+@[^\s@]+\.[^\s@]+/iu.test(text);
}
