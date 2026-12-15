import type { Artifact, ArtifactKind } from "../api";

/** The last component of a path, whichever separator the agent recorded. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

/**
 * The directory of `path`, shown relative to the project root when inside it. Inside means a
 * separator ends the root: `/work/app2` is not inside `/work/app`. A root may be recorded with
 * its trailing separator.
 */
export function directory(path: string, projectId: string): string {
  const dir = path.slice(0, path.length - fileName(path).length);
  const root = projectId.replace(/[\\/]$/, "");
  const rest = dir.slice(root.length);
  if (root !== "" && dir.startsWith(root) && /^[\\/]/.test(rest)) return rest.slice(1);
  return dir;
}

/** The short type a row shows: the file's extension, as the user sees it in a file manager. */
export function extension(path: string, kind: ArtifactKind): string {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  if (dot > 0) return name.slice(dot + 1).toUpperCase();
  return kind === "web_page" ? "HTML" : kind.toUpperCase();
}

export type Day = "today" | "yesterday" | "earlier";

/** Which group a time falls in, by the local calendar day of `now`. */
export function dayOf(ms: number | null, now: Date = new Date()): Day {
  if (ms === null) return "earlier";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ms >= startOfToday) return "today";
  const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  return ms >= startOfYesterday ? "yesterday" : "earlier";
}

/** What an artifact is called: the title the document gives itself, or else its file's name. */
export function artifactTitle(artifact: Pick<Artifact, "title" | "path">): string {
  return artifact.title ?? fileName(artifact.path);
}
