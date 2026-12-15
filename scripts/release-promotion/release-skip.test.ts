import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
const workflow = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");

test("one dispatch builds only stable packages and publishes after all selected checks", () => {
  assert.doesNotMatch(workflow, /internal|prerelease/i);
  assert.match(workflow, /^  CATCH_RELEASE_CHANNEL: stable$/mu);
  for (const command of ["bash scripts/sign-macos-release.sh", "node scripts/build-windows-release.ts"]) {
    assert.equal(workflow.split(command).length, 2);
  }
  for (const platform of ["macos", "windows"]) {
    assert.ok(workflow.includes("node scripts/release-promotion/verify-" + platform + ".ts"));
  }
  assert.ok(workflow.includes("needs: [validate, package, package-windows]"));
  assert.ok(workflow.includes("needs.package.result == 'success'"));
  assert.ok(workflow.includes("inputs.build_windows && needs.package-windows.result == 'success'"));
  assert.ok(workflow.includes("!inputs.build_windows && needs.package-windows.result == 'skipped'"));
  const withdraw = readFileSync(
    new URL("../../.github/workflows/withdraw-release.yml", import.meta.url),
    "utf8",
  );
  for (const section of [workflow.split("  publish:\n")[1], withdraw]) {
    assert.doesNotMatch(section, /secrets\./u);
    assert.deepEqual(section.match(/vars\.\w+/gu), ["vars.CATCH_UPDATER_PUBLIC_KEY"]);
    assert.ok(section.includes("GH_TOKEN: ${{ github.token }}"));
  }
  assert.equal(workflow.match(/contents: write/gu)?.length, 1);
  assert.ok(workflow.includes("node scripts/release.mjs publish"));
  assert.equal(workflow.split("  publish:\n")[1].includes("contents: write"), true);
  assert.match(workflow, /on:\n  workflow_dispatch:/u);
  assert.doesNotMatch(workflow, /^  schedule:/mu);
});

test("the sealed input decision gates every packaging and publication job", () => {
  assert.match(workflow, /publish: \$\{\{ steps\.inputs\.outputs\.publish \}\}/u);
  for (const job of ["package", "package-windows", "publish"]) {
    const section = workflow.split(`\n  ${job}:\n`)[1].split(/\n  [a-z-]+:\n/u)[0];
    const condition = section.match(/(?:^|\n)    if: ([^\n]+)(?:\n      [^\n]+)*/u)?.[0];
    assert.ok(
      condition?.includes("needs.validate.outputs.publish == 'true'"),
      `${job} must require publication`,
    );
  }
  assert.match(workflow, /if: steps\.inputs\.outputs\.created == 'true'/u);
});
