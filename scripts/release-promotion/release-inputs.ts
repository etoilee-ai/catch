// Resolve once before packaging; retries use the same version and release notes.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  newestTag,
  nextPatch,
  readPublishedVersions,
  releaseDecision,
  sealPlan,
  validatePlan,
  validateVersion,
} from "./release-plan.ts";

import { collectNotesSources } from "./notes-data.ts";
import { notesConfig, summarizeNotes } from "./notes-api.ts";
import { generatedNotes } from "./notes-record.ts";
import { earlierGatesSkippedInputs } from "./release-retry.ts";
import { verifyReleaseTag } from "./release-tag.ts";

const { env } = process;
function required(name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}
const source = {
  repository: required("GITHUB_REPOSITORY"),
  runId: required("GITHUB_RUN_ID"),
  sha: required("GITHUB_SHA"),
};
const directory = join(required("RUNNER_TEMP"), "release-inputs");
const path = join(directory, "inputs.json");
mkdirSync(directory, { recursive: true });
const execute = (command: string, args: string[]) =>
  execFileSync(command, args, {
    encoding: "utf8",
    timeout: 60_000,
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();

let restored = false;
async function resolve() {
  const attempt = Number(required("GITHUB_RUN_ATTEMPT"));
  if (attempt > 1) {
    let downloaded = false;
    try {
      execute("gh", [
        "run",
        "download",
        source.runId,
        "--repo",
        source.repository,
        "--name",
        "release-inputs",
        "--dir",
        directory,
      ]);
      downloaded = true;
    } catch (cause) {
      const skipped = await earlierGatesSkippedInputs(source, attempt, async (command, args) =>
        execute(command, args),
      ).catch(() => false);
      if (!skipped)
        throw new Error(
          "Saved release inputs are unavailable. Start a new Release workflow run; retries must not allocate a new version.",
          { cause },
        );
    }
    if (downloaded) {
      restored = true;
      return validatePlan(JSON.parse(readFileSync(path, "utf8")), source);
    }
  }
  const explicit = env.CATCH_RELEASE_VERSION?.trim();
  const notes = env.CATCH_RELEASE_NOTES?.trim();
  const tags =
    !explicit || !notes
      ? execute("gh", [
          "api",
          "--paginate",
          `repos/${source.repository}/tags?per_page=100`,
          "--jq",
          ".[].name",
        ]).split("\n")
      : [];
  const version = explicit || nextPatch(tags, await readPublishedVersions(source.repository));
  validateVersion(version);
  if (notes) return sealPlan({ ...source, version, notes, evidence: { kind: "manual" } });
  verifyReleaseTag(source, `v${version}`, execute);
  const previous = newestTag(tags);
  if (!previous)
    throw new Error("No baseline release tag; supply reviewed manual notes for the first release");
  const sources = await collectNotesSources(source.repository, previous, source.sha, async (command, args) =>
    execute(command, args),
  );
  const result = sources.length ? await summarizeNotes(notesConfig(env), sources) : null;
  return sealPlan({
    ...source,
    version,
    ...generatedNotes(source.repository, source.sha, version, previous, sources, result),
  });
}
const plan = await resolve();
writeFileSync(path, JSON.stringify(plan, null, 2) + "\n");
const decision = releaseDecision(plan, env.GITHUB_EVENT_NAME);
appendFileSync(required("GITHUB_OUTPUT"), `created=${!restored}\npublish=${decision.publish}\n`);
if (decision.publish) {
  for (const [key, value] of Object.entries({ version: plan.version, notes: plan.notes })) {
    const delimiter = randomUUID();
    appendFileSync(required("GITHUB_OUTPUT"), `${key}<<${delimiter}\n${value}\n${delimiter}\n`);
    appendFileSync(
      required("GITHUB_ENV"),
      `CATCH_RELEASE_${key.toUpperCase()}<<${delimiter}\n${value}\n${delimiter}\n`,
    );
  }
  appendFileSync(
    required("GITHUB_STEP_SUMMARY"),
    `Release **${plan.version}** from \`${plan.sha}\`; stable update feed and GitHub Release.\n`,
  );
} else {
  appendFileSync(
    required("GITHUB_STEP_SUMMARY"),
    `Scheduled release skipped: ${decision.reason}. No packages, release tag or update feed will be published.\n`,
  );
}
