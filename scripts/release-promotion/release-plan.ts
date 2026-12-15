import { createHash } from "node:crypto";
import { validateNotesEvidence } from "./notes-record.ts";
import type { NotesEvidence } from "./notes-record.ts";
import { boundedText, older } from "./feed.ts";
import { download, stableFeed } from "./feed-address.ts";
import { targets } from "./targets.ts";

const semver = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u;
const releaseTag = /^v((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))$/u;

export interface ReleaseSource {
  repository: string;
  runId: string;
  sha: string;
}
export interface ReleasePlan extends ReleaseSource {
  schema: 2;
  evidence: NotesEvidence;
  digest: string;
  version: string;
  notes: string;
}

export function validateVersion(version: string): void {
  if (!semver.test(version)) throw new Error("Use a release version like 0.1.1");
}

export function versionOfTag(tag: string): string | undefined {
  return releaseTag.exec(tag)?.[1];
}

export function newestTag(tags: string[]): string | undefined {
  return tags
    .filter((tag) => versionOfTag(tag))
    .reduce<string | undefined>((latest, tag) => {
      return !latest || older(versionOfTag(latest)!, versionOfTag(tag)!) ? tag : latest;
    }, undefined);
}

/** Tags keep withdrawn numbers reserved even when Latest points at an earlier release. */
export function nextPatch(tags: string[], feeds: unknown[]): string {
  const versions = tags.map(versionOfTag).filter((version) => version !== undefined);
  for (const value of feeds) {
    const version = (value as { version?: unknown } | null)?.version;
    if (typeof version !== "string" || !semver.test(version)) throw new Error("Invalid published version");
    versions.push(version);
  }
  if (!versions.length)
    throw new Error("No published version; supply an explicit version for the first release");
  const latest = versions.reduce((a, b) => (older(a, b) ? b : a));
  const [major, minor, patch] = latest.split(".");
  return `${major}.${minor}.${BigInt(patch) + 1n}`;
}

export async function readPublishedVersions(base: string, request = fetch): Promise<unknown[]> {
  const feeds = await Promise.all(
    targets.map(async (target) => {
      const url = stableFeed(base, target);
      const response = await download(url, request);
      if (response.status === 404) return [];
      if (!response.ok) throw new Error(`Cannot select a release version (HTTP ${response.status}): ${url}`);
      return [JSON.parse(await boundedText(response)) as unknown];
    }),
  );
  return feeds.flat();
}

export function validatePlan(value: unknown, source: ReleaseSource): ReleasePlan {
  const plan = value as ReleasePlan | null;
  if (
    !plan ||
    plan.schema !== 2 ||
    plan.digest !== planDigest(plan) ||
    plan.repository !== source.repository ||
    plan.runId !== source.runId ||
    plan.sha !== source.sha ||
    typeof plan.version !== "string" ||
    !semver.test(plan.version) ||
    typeof plan.notes !== "string" ||
    !plan.notes.trim()
  )
    throw new Error("Invalid or mismatched release inputs; start a new run if the saved inputs expired");
  validateNotesEvidence(plan.evidence, plan.repository, plan.sha, plan.version, plan.notes);
  return plan;
}

function planDigest(plan: Omit<ReleasePlan, "digest">): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        plan.schema,
        plan.repository,
        plan.runId,
        plan.sha,
        plan.version,
        plan.notes,
        plan.evidence,
      ]),
    )
    .digest("hex");
}

export function sealPlan(plan: Omit<ReleasePlan, "schema" | "digest">): ReleasePlan {
  const value = { ...plan, schema: 2 as const };
  return validatePlan({ ...value, digest: planDigest(value) }, plan);
}

/** Manual runs can ship the same source intentionally, for example to add a platform package. */
export function releaseDecision(
  plan: ReleasePlan,
  event: string | undefined,
): { publish: true } | { publish: false; reason: "no new commits" | "no user-facing changes" } {
  if (event !== "schedule" || plan.evidence.kind !== "generated") return { publish: true };
  if (!plan.evidence.sources.length) return { publish: false, reason: "no new commits" };
  if (!plan.evidence.summary.items.length) return { publish: false, reason: "no user-facing changes" };
  return { publish: true };
}
