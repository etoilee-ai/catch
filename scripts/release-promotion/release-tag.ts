import type { ReleaseSource } from "./release-plan.ts";

/** The commits endpoint peels annotated tags, matching the SHA packaging actually uses. */
export function verifyReleaseTag(
  source: Pick<ReleaseSource, "repository" | "sha">,
  tag: string,
  execute: (command: string, args: string[]) => string,
): void {
  const tagRef = `refs/tags/${tag}`;
  const refs = execute("gh", [
    "api",
    "--paginate",
    `repos/${source.repository}/git/matching-refs/tags/${tag}`,
    "--jq",
    ".[].ref",
  ]);
  if (!refs.split("\n").includes(tagRef)) return;
  const taggedSha = execute("gh", [
    "api",
    `repos/${source.repository}/commits/${tagRef}`,
    "--jq",
    ".sha",
  ]).trim();
  if (taggedSha !== source.sha)
    throw new Error(`${tag} points to ${taggedSha}, but this release is built from ${source.sha}`);
}
