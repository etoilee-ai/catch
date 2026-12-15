import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dispatch, fixture } from "./test-fixture.ts";
import { targets } from "./targets.ts";

const workflow = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
const publishJob = workflow.split("  publish:\n")[1];
const cli = fileURLToPath(new URL("artifact-attempt.ts", import.meta.url));

function select(root: string, changes: NodeJS.ProcessEnv = {}) {
  const output = join(root, "output");
  writeFileSync(output, "");
  const result = spawnSync(process.execPath, [cli], {
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_OUTPUT: output,
      GITHUB_RUN_ATTEMPT: "3",
      CATCH_BUILD_WINDOWS: "true",
      CATCH_MACOS_AARCH64_ATTEMPT: "2",
      CATCH_MACOS_X86_64_ATTEMPT: "2",
      CATCH_WINDOWS_ATTEMPT: "2",
      ...changes,
    },
  });
  return { ...result, output: readFileSync(output, "utf8") };
}

test("the publication entry point retains the build attempt and rejects missing or mixed job outputs", () => {
  const root = mkdtempSync(join(tmpdir(), "catch-attempt-"));
  try {
    assert.equal(select(root).output, "attempt=2\n");
    assert.equal(
      select(root, { CATCH_BUILD_WINDOWS: "false", CATCH_WINDOWS_ATTEMPT: "" }).output,
      "attempt=2\n",
    );
    for (const changes of [
      { CATCH_MACOS_AARCH64_ATTEMPT: "" },
      { CATCH_MACOS_X86_64_ATTEMPT: "3" },
      { CATCH_WINDOWS_ATTEMPT: "3" },
      { CATCH_WINDOWS_ATTEMPT: "" },
      { GITHUB_RUN_ATTEMPT: "1" },
    ]) {
      const result = select(root, changes);
      assert.notEqual(result.status, 0);
      assert.equal(result.output, "");
      assert.match(result.stderr, /one completed build attempt/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("workflow retries download the exact original candidates and installers before validating them", async () => {
  const original = await fixture();
  const root = mkdtempSync(join(tmpdir(), "catch-workflow-retry-"));
  try {
    assert.match(publishJob, /run: node scripts\/release-promotion\/artifact-attempt.ts/);
    for (const target of targets) {
      const output =
        target === "windows-x86_64" ? "package-windows.outputs.attempt" : `package.outputs.${target}`;
      assert.ok(publishJob.includes(`\${{ needs.${output} }}`));
      assert.ok(
        workflow.includes(
          `name: stable-candidate-${target === "windows-x86_64" ? target : "${{ matrix.target }}"}-attempt-\${{ github.run_attempt }}`,
        ),
      );
    }
    assert.doesNotMatch(publishJob, /github\.run_attempt|pattern:/);
    assert.doesNotMatch(workflow, /overwrite: true/);
    // Model retained attempt-2 artifacts while the publishing job runs in attempt 3.
    const artifacts = join(root, "artifacts");
    mkdirSync(artifacts);
    for (const target of targets) {
      cpSync(join(original, target), join(artifacts, `stable-candidate-${target}-attempt-2`), {
        recursive: true,
      });
    }
    const expression = "steps.source.outputs.attempt";
    const downloads = [
      ...publishJob.matchAll(
        /- uses: actions\/download-artifact@[^\n]+\n(?:        if: [^\n]+\n)?        with:\n          name: ([^\n]+)\n          path: ([^\n]+)/gu,
      ),
    ];
    assert.equal(downloads.length, 3);
    for (const [, name, path] of downloads) {
      assert.ok(name.includes(`\${{ ${expression} }}`));
      cpSync(
        join(artifacts, name.replace(`\${{ ${expression} }}`, "2")),
        path.replace("${{ runner.temp }}", join(root, "publish")),
        { recursive: true },
      );
    }
    assert.match(publishJob, /CATCH_SOURCE_RUN_ATTEMPT: \$\{\{ steps\.source\.outputs\.attempt \}\}/);
    const candidates = join(root, "publish", "candidates");
    const verify = () =>
      spawnSync(
        process.execPath,
        [fileURLToPath(new URL("run.ts", import.meta.url)), "candidates", candidates],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            ...dispatch,
          },
        },
      );
    const valid = verify();
    assert.equal(valid.status, 0, valid.stderr);
    const manifest = join(candidates, "macos-aarch64", "candidate.json");
    const candidate = readFileSync(manifest, "utf8");
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(candidate), attempt: 3 }));
    assert.match(verify().stderr, /manifest does not match/);
    writeFileSync(manifest, candidate);
    writeFileSync(join(candidates, "macos-aarch64", "Catch.dmg"), "changed bytes");
    assert.match(verify().stderr, /Candidate bytes changed/);
  } finally {
    rmSync(original, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
