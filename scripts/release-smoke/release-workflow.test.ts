import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { macosTargets, packages } from "../release-promotion/targets.ts";
import { readPrevious, stableFeed } from "./previous.ts";

const workflow = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");

test("both platforms require the offline native continuation gate", () => {
  for (const job of ["package", "package-windows"]) {
    const section = workflow.split(`\n  ${job}:\n`)[1]?.split(/\n  [a-z-]+:\n/u)[0];
    assert.ok(section);
    const title = "Test the stable candidate against the published predecessor";
    const step = section.split(`      - name: ${title}\n`)[1]?.split(/\n      - /u)[0];
    assert.ok(step, `Missing final installer smoke step: ${title}`);
    assert.match(
      step,
      /--offline-agent/u,
      "Final installers must verify native Continue/reply/close (docs/release.md)",
    );
  }
});

/** Exercise the actual workflow shell without building, installing or publishing a package. */
function smokeArguments(job: string, event: string, bootstrap = "", firstWindows = "") {
  const section = workflow.split(`\n  ${job}:\n`)[1]?.split(/\n  [a-z-]+:\n/u)[0];
  const step = section
    ?.split("      - name: Test the stable candidate against the published predecessor\n")[1]
    ?.split("      - name:")[0];
  assert.ok(step, `No predecessor smoke step in ${job}`);
  assert.match(step, /BOOTSTRAP: \$\{\{ inputs.bootstrap \}\}/u);
  if (job === "package-windows") assert.match(step, /FIRST_WINDOWS: \$\{\{ inputs.first_windows \}\}/u);
  const run = step.split("        run: |\n")[1];
  assert.ok(run, "Predecessor smoke must have an executable shell block");
  const output = execFileSync(
    "bash",
    ["--noprofile", "--norc", "-e", "-c", `node() { printf '%s\\0' "$@"; }\n${run}`],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: event,
        BOOTSTRAP: bootstrap,
        FIRST_WINDOWS: firstWindows,
        RUNNER_TEMP: "/tmp/catch-workflow-fixture",
        CATCH_RELEASE_VERSION: "1.0.1",
      },
    },
  );
  const args = output.split("\0").filter(Boolean);
  assert.ok(args.includes("--previous"));
  assert.equal(args[args.indexOf("--channel") + 1], "stable");
  return args;
}

for (const [event, input, allowed] of [
  ["schedule", "", false],
  ["workflow_dispatch", "false", false],
  ["workflow_dispatch", "true", true],
] as const) {
  test(`${event} bootstrap=${input || "absent"}: only each Mac platform's HTTP 404 can be first release`, async () => {
    const args = smokeArguments("package", event, input);
    assert.equal(args[0], "scripts/release-smoke/run.ts");
    assert.ok(args.includes("--signed"));
    assert.equal(args.includes("--bootstrap"), allowed);
    for (const target of macosTargets) {
      const feed = stableFeed("example/catch", target);
      const options = { bootstrap: args.includes("--bootstrap") };
      const missing: typeof fetch = async (url, init) => {
        assert.equal(String(url), feed.href);
        assert.equal(init?.redirect, "manual");
        assert.equal(init?.cache, "no-store");
        return new Response(null, { status: 404 });
      };
      const previous = readPrevious(feed, target, "1.0.1", options, missing);
      if (allowed) assert.equal(await previous, null);
      else await assert.rejects(previous, /HTTP 404/u);

      const { platform } = packages[target];
      const found: typeof fetch = async () =>
        Response.json({
          version: "1.0.0",
          platforms: {
            [platform]: {
              url: `https://github.com/example/catch/releases/download/v1.0.0/Catch-v1.0.0-${target}.app.tar.gz`,
              signature: "fixture-signature",
            },
          },
        });
      assert.equal((await readPrevious(feed, target, "1.0.1", options, found))?.version, "1.0.0");
      for (const status of [301, 403, 429, 500, 503])
        await assert.rejects(
          readPrevious(feed, target, "1.0.1", options, async () => new Response(null, { status })),
          new RegExp(`HTTP ${status}`, "u"),
        );
      for (const body of ["not JSON", JSON.stringify({ version: "1.0.0", platforms: {} })])
        await assert.rejects(readPrevious(feed, target, "1.0.1", options, async () => new Response(body)));
      await assert.rejects(
        readPrevious(feed, target, "1.0.1", options, async () => {
          throw new Error("fixture TLS failure");
        }),
        /TLS failure/u,
      );
    }
  });
}

test("Windows keeps its explicit manual bootstrap and first-Windows controls", () => {
  for (const event of ["schedule", "workflow_dispatch"]) {
    const args = smokeArguments("package-windows", event);
    assert.equal(args[0], "scripts/release-smoke/windows.ts");
    assert.ok(!args.includes("--bootstrap"));
    assert.ok(!args.includes("--first-windows"));
  }
  assert.ok(smokeArguments("package-windows", "workflow_dispatch", "true").includes("--bootstrap"));
  assert.ok(
    smokeArguments("package-windows", "workflow_dispatch", "false", "true").includes("--first-windows"),
  );
  assert.match(workflow, /package-windows:\n    if: inputs.build_windows/u);
});

test("release eligibility is checked before a paid summary can be requested", () => {
  const eligibility = workflow.indexOf("      - name: Check CI for this commit\n");
  const summary = workflow.indexOf(
    "      - name: Resolve the version and release notes, retaining them on retries\n",
  );
  assert.ok(
    eligibility >= 0 && eligibility < summary,
    "Check CI before resolving release notes to avoid API spend for ineligible commits (docs/release.md)",
  );
});

const mac = readFileSync(new URL("../../.github/workflows/macos-package-smoke.yml", import.meta.url), "utf8");

test("only manual macOS smoke runs upload the Dev app", () => {
  const upload = mac.split("\n      - ").find((step) => step.includes("path: target/debug/bundle/macos/"));
  assert.ok(upload);
  assert.match(upload, /^        if: github.event_name == 'workflow_dispatch'$/mu);
});

test("native continuation stays manual on macOS and accompanies the Windows installer artifact", () => {
  const build = mac
    .split("      - name: Build the external offline ACP peer for manual validation\n")[1]
    ?.split("      - ")[0];
  assert.ok(build);
  assert.match(build, /if: github.event_name == 'workflow_dispatch' && inputs.continue-smoke/u);
  assert.match(
    mac,
    /CONTINUE_SMOKE: \$\{\{ github.event_name == 'workflow_dispatch' && inputs.continue-smoke \}\}/u,
  );
  const windows = readFileSync(
    new URL("../../.github/workflows/windows-validation.yml", import.meta.url),
    "utf8",
  );
  assert.match(windows, /target\/debug\/bundle\/nsis\/catch-smoke-agent\.exe/u);
  assert.match(windows, /--offline-agent target\/debug\/bundle\/nsis\/catch-smoke-agent\.exe/u);
});
