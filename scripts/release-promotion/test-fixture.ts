import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seal, workflow, type Expected } from "./candidate.ts";
import { firstStable, firstWindows, packageFiles, packages, targets, type Target } from "./targets.ts";

export const expected: Expected = {
  repository: "example/catch",
  runId: "123",
  attempt: 2,
  sha: "a".repeat(40),
  version: "1.2.3",
  publicKey: "test-key",
};
export const dispatch = {
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_WORKFLOW_REF: `${expected.repository}/${workflow}@refs/heads/main`,
  GITHUB_REPOSITORY: expected.repository,
  GITHUB_RUN_ID: expected.runId,
  GITHUB_SHA: expected.sha,
  GITHUB_RUN_ATTEMPT: "3",
  CATCH_RELEASE_CHANNEL: "stable",
  CATCH_SOURCE_RUN_ATTEMPT: String(expected.attempt),
  CATCH_BUILD_WINDOWS: "true",
  CATCH_RELEASE_NOTES: "Reviewed release notes\n- Keep the original artifacts",
  CATCH_RELEASE_VERSION: expected.version,
  CATCH_UPDATER_PUBLIC_KEY: expected.publicKey,
};

export function smokeReport(target: Target, previous: string | null, windowsListed = true) {
  const { system, architecture } = packages[target];
  const upgrade =
    previous === null ? firstStable : system === "win32" && !windowsListed ? firstWindows : "passed";
  return {
    platform: system,
    channel: "stable",
    version: expected.version,
    architecture,
    fresh: "passed",
    restart: "passed",
    result: "passed",
    upgrade,
    ...(previous === null || upgrade === firstWindows ? {} : { previousVersion: previous }),
  };
}

/**
 * Sealed candidates of every target. `windowsListed` false is a stable feed at `previous` that has
 * no Windows package yet.
 */
export async function fixture(previous: string | null = "1.2.2", windowsListed = true) {
  const root = mkdtempSync(join(tmpdir(), "catch-candidate-"));
  for (const target of targets) {
    const folder = join(root, target);
    mkdirSync(folder);
    for (const name of packageFiles(target))
      writeFileSync(join(folder, name), `${target} original bytes: ${name}`);
    writeFileSync(
      join(folder, "release-config.json"),
      JSON.stringify({
        version: expected.version,
        identifier: "ai.etoilee.catch",
        productName: "Catch",
        plugins: {
          updater: {
            pubkey: expected.publicKey,
            requireSignedVersion: true,
            endpoints: [
              "https://github.com/example/catch/releases/latest/download/latest-{{target}}-{{arch}}.json",
            ],
          },
        },
      }),
    );
    writeFileSync(
      join(folder, "smoke-report.json"),
      JSON.stringify(smokeReport(target, previous, windowsListed)),
    );
    await seal(folder, target, expected, "Reviewed release notes\n- Keep the original artifacts");
  }
  return root;
}
