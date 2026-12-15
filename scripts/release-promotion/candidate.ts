import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { updaterEndpoint } from "./feed-address.ts";
import {
  firstStable,
  firstWindows,
  macosTargets,
  packageFiles,
  packages,
  targets,
  type Target,
} from "./targets.ts";

/** What a sealed candidate holds: the built package and the evidence that it was tested. */
export function candidateFiles(target: Target): string[] {
  return [...packageFiles(target), "release-config.json", "smoke-report.json"];
}
export const workflow = ".github/workflows/release.yml";
const semver = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u;

export interface Source {
  repository: string;
  runId: string;
  attempt: number;
  sha: string;
}

export interface Expected extends Source {
  version: string;
  publicKey: string;
}

export interface Candidate extends Source {
  schema: 4;
  channel: "stable";
  workflow: typeof workflow;
  version: string;
  notes: string;
  target: Target;
  identifier: "ai.etoilee.catch";
  productName: "Catch";
  feed: string;
  publicKeySha256: string;
  predecessorVersion: string | null;
  files: Record<string, { size: number; sha256: string }>;
}

export function inputs(env: NodeJS.ProcessEnv): Expected {
  const required = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Missing ${name}`);
    return value;
  };
  // Publication only consumes artifacts from this dispatch, including retries of failed jobs.
  const attempt = Number(required("GITHUB_RUN_ATTEMPT"));
  if (
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_WORKFLOW_REF !== `${env.GITHUB_REPOSITORY}/${workflow}@refs/heads/main` ||
    env.CATCH_RELEASE_CHANNEL !== "stable"
  )
    throw new Error("Only the stable Release workflow on main can publish packages");
  const source = {
    repository: required("GITHUB_REPOSITORY"),
    runId: required("GITHUB_RUN_ID"),
    attempt: Number(required("CATCH_SOURCE_RUN_ATTEMPT")),
    sha: required("GITHUB_SHA"),
    version: required("CATCH_RELEASE_VERSION"),
    publicKey: required("CATCH_UPDATER_PUBLIC_KEY"),
  };
  if (
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(source.repository) ||
    !/^[1-9][0-9]*$/u.test(source.runId) ||
    !Number.isSafeInteger(source.attempt) ||
    source.attempt < 1 ||
    !Number.isSafeInteger(attempt) ||
    source.attempt > attempt ||
    !/^[0-9a-f]{40}$/u.test(source.sha) ||
    !semver.test(source.version)
  ) {
    throw new Error("Invalid candidate source run, attempt, commit or version");
  }
  updaterEndpoint(source.repository);
  return source;
}

export async function verifiedRelease(folder: string, env: NodeJS.ProcessEnv) {
  const expected = inputs(env);
  if (env.CATCH_BUILD_WINDOWS !== "true" && env.CATCH_BUILD_WINDOWS !== "false")
    throw new Error("Missing Windows build selection");
  const selected = env.CATCH_BUILD_WINDOWS === "true" ? targets : macosTargets;
  const candidate = await verifyCandidates(folder, expected, selected);
  if (candidate.notes !== env.CATCH_RELEASE_NOTES?.trim())
    throw new Error("Release notes differ from the tested packages");
  return candidate;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

function json(path: string): unknown {
  if (!lstatSync(path).isFile()) throw new Error(`Expected a regular file: ${path}`);
  return JSON.parse(readFileSync(path, "utf8"));
}

export async function fingerprint(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size === 0) throw new Error(`Expected a nonempty regular file: ${path}`);
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return { size: stat.size, sha256: hash.digest("hex") };
}

function validateConfig(folder: string, expected: Expected): void {
  const config = json(join(folder, "release-config.json")) as {
    version?: string;
    identifier?: string;
    productName?: string;
    plugins?: { updater?: { pubkey?: string; endpoints?: unknown; requireSignedVersion?: boolean } };
  };
  const updater = config.plugins?.updater;
  if (
    config.version !== expected.version ||
    config.identifier !== "ai.etoilee.catch" ||
    config.productName !== "Catch" ||
    updater?.pubkey?.trim() !== expected.publicKey ||
    updater.requireSignedVersion !== true ||
    JSON.stringify(updater.endpoints) !== JSON.stringify([updaterEndpoint(expected.repository)])
  ) {
    throw new Error(
      "Stable candidate configuration has the wrong version, bundle identity, feed or signing key",
    );
  }
}

function validateSmoke(folder: string, target: Target, expected: Expected): string | null {
  const report = json(join(folder, "smoke-report.json")) as Record<string, unknown>;
  const { system, architecture } = packages[target];
  // Each platform records its own feed; Windows may first ship after macOS.
  const upgrades = ["passed", firstStable, ...(system === "win32" ? [firstWindows] : [])];
  if (
    report.channel !== "stable" ||
    report.version !== expected.version ||
    report.platform !== system ||
    report.architecture !== architecture ||
    report.result !== "passed" ||
    report.fresh !== "passed" ||
    report.restart !== "passed" ||
    !upgrades.includes(report.upgrade as string)
  ) {
    throw new Error("Stable candidate has no successful fresh-install and predecessor-upgrade smoke report");
  }
  if (report.upgrade === firstStable || report.upgrade === firstWindows) {
    if (report.previousVersion !== undefined)
      throw new Error("Bootstrap cannot include a previous stable version");
    return null;
  }
  const previous = report.previousVersion;
  if (typeof previous !== "string" || !semver.test(previous))
    throw new Error("Missing tested predecessor version");
  const before = previous.split(".").map(BigInt);
  const after = expected.version.split(".").map(BigInt);
  const difference = after.findIndex((part, index) => part !== before[index]);
  if (difference < 0 || after[difference] < before[difference])
    throw new Error("Candidate must be newer than its tested predecessor");
  return previous;
}

export async function seal(
  folder: string,
  target: Target,
  expected: Expected,
  notes: string,
): Promise<Candidate> {
  if (!targets.includes(target) || !notes.trim()) throw new Error("Missing candidate target or notes");
  validateConfig(folder, expected);
  const predecessorVersion = validateSmoke(folder, target, expected);
  const hashes: Candidate["files"] = {};
  for (const name of candidateFiles(target)) hashes[name] = await fingerprint(join(folder, name));
  const candidate: Candidate = {
    schema: 4,
    channel: "stable",
    workflow,
    repository: expected.repository,
    runId: expected.runId,
    attempt: expected.attempt,
    sha: expected.sha,
    version: expected.version,
    notes: notes.trim(),
    target,
    identifier: "ai.etoilee.catch",
    productName: "Catch",
    feed: updaterEndpoint(expected.repository),
    publicKeySha256: digest(expected.publicKey),
    predecessorVersion,
    files: hashes,
  };
  writeFileSync(join(folder, "candidate.json"), JSON.stringify(candidate, null, 2) + "\n", { flag: "wx" });
  return candidate;
}

export async function verify(folder: string, target: Target, expected: Expected): Promise<Candidate> {
  const candidate = json(join(folder, "candidate.json")) as Candidate;
  const source: Source = expected;
  if (
    candidate.schema !== 4 ||
    candidate.channel !== "stable" ||
    candidate.workflow !== workflow ||
    candidate.repository !== source.repository ||
    candidate.runId !== source.runId ||
    candidate.attempt !== source.attempt ||
    candidate.sha !== source.sha ||
    candidate.version !== expected.version ||
    candidate.target !== target ||
    candidate.identifier !== "ai.etoilee.catch" ||
    candidate.productName !== "Catch" ||
    candidate.feed !== updaterEndpoint(expected.repository) ||
    candidate.publicKeySha256 !== digest(expected.publicKey) ||
    typeof candidate.notes !== "string" ||
    !candidate.notes.trim()
  ) {
    throw new Error("Candidate manifest does not match the approved stable source, identity or feed");
  }
  const files = candidateFiles(target);
  if (JSON.stringify(readdirSync(folder).sort()) !== JSON.stringify([...files, "candidate.json"].sort())) {
    throw new Error("Candidate contains missing or unexpected files");
  }
  for (const name of files) {
    const actual = await fingerprint(join(folder, name));
    if (actual.sha256 !== candidate.files?.[name]?.sha256 || actual.size !== candidate.files?.[name]?.size) {
      throw new Error(`Candidate bytes changed: ${name}`);
    }
  }
  validateConfig(folder, expected);
  if (candidate.predecessorVersion !== validateSmoke(folder, target, expected)) {
    throw new Error("Candidate predecessor does not match its upgrade smoke test");
  }
  return candidate;
}

export type ReadyCandidate = Candidate & {
  manifestSha256: Partial<Record<Target, string>>;
  selectedTargets: readonly [Target, ...Target[]];
  predecessors: Partial<Record<Target, string | null>>;
};

/** Exactly the macOS pair or all three candidates, from the same source attempt. */
export async function verifyCandidates(
  folder: string,
  expected: Expected,
  requiredTargets: readonly Target[],
): Promise<ReadyCandidate> {
  const names = readdirSync(folder)
    .filter((name) => lstatSync(join(folder, name)).isDirectory())
    .sort();
  const selectedTargets = [macosTargets, targets].find((set) => isDeepStrictEqual([...set].sort(), names));
  if (!selectedTargets)
    throw new Error("Candidates must contain exactly both macOS targets or all three targets");
  if (!isDeepStrictEqual([...selectedTargets], [...requiredTargets]))
    throw new Error("Candidate targets do not match the source run");
  const candidates = await verifyCandidateSet(folder, expected, selectedTargets);
  const manifestSha256: ReadyCandidate["manifestSha256"] = {};
  const predecessors: ReadyCandidate["predecessors"] = {};
  for (const candidate of candidates) {
    const target = candidate.target;
    manifestSha256[target] = (await fingerprint(join(folder, target, "candidate.json"))).sha256;
    predecessors[target] = candidate.predecessorVersion;
  }
  return { ...candidates[0], manifestSha256, selectedTargets, predecessors };
}

export async function verifyCandidateSet(
  folder: string,
  expected: Expected,
  selectedTargets: readonly [Target, ...Target[]],
): Promise<[Candidate, ...Candidate[]]> {
  const [firstTarget, ...otherTargets] = selectedTargets;
  const [first, ...others] = await Promise.all([
    verify(join(folder, firstTarget), firstTarget, expected),
    ...otherTargets.map((target) => verify(join(folder, target), target, expected)),
  ]);
  if (others.some(({ notes }) => notes !== first.notes))
    throw new Error("Candidate targets have different release notes");
  return [first, ...others];
}

/** The feed records hashes of every sealed manifest, which in turn bind every original asset. */
export function publicationMarker(candidate: ReadyCandidate) {
  return {
    repository: candidate.repository,
    runId: candidate.runId,
    attempt: candidate.attempt,
    sha: candidate.sha,
    manifestSha256: candidate.manifestSha256,
  };
}

export function publicationDecision(
  current: unknown | null,
  candidate: ReadyCandidate,
  target: Target,
): "publish" | "already-published" {
  if (current === null) {
    if (candidate.predecessors[target] !== null)
      throw new Error("The tested stable feed disappeared; refusing publication");
    return "publish";
  }
  const feed = current as { version?: unknown; candidate?: unknown };
  if (feed.version === candidate.version && isDeepStrictEqual(feed.candidate, publicationMarker(candidate)))
    return "already-published";
  if (feed.version !== candidate.predecessors[target]) {
    throw new Error("The stable feed changed after the upgrade smoke test; build and test a new release");
  }
  return "publish";
}
