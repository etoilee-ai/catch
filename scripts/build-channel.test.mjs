import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildChannel } from "./build-channel.mjs";
import { cliCommand, cliVersion } from "./cli-command.ts";
import { packages, targets } from "./release-promotion/targets.ts";

test("development and preview packages cannot select the stable identity by default", () => {
  assert.equal(buildChannel("dev", [], {}).config.identifier, "ai.etoilee.catch.dev");
  assert.equal(buildChannel("build", ["--debug"], {}).config.productName, "Catch Dev");
  assert.equal(buildChannel("build", ["-d"], {}).config.productName, "Catch Dev");
  assert.equal(buildChannel("build", [], {}).config.identifier, "ai.etoilee.catch");
  assert.throws(() => buildChannel("dev", [], { CATCH_RELEASE_CHANNEL: "stable" }));
  assert.throws(() => buildChannel("build", [], { CATCH_RELEASE_CHANNEL: "typo" }));
  assert.throws(() => buildChannel("build", [], { CATCH_RELEASE_CHANNEL: "internal" }));
});

test("development, nightly and stable bundles can be installed side by side", () => {
  const channels = ["dev", "nightly", "stable"];
  const configs = channels.map(
    (channel) => buildChannel("build", [], { CATCH_RELEASE_CHANNEL: channel }).config,
  );
  assert.deepEqual(
    configs.map((config) => config.identifier),
    ["ai.etoilee.catch.dev", "ai.etoilee.catch.nightly", "ai.etoilee.catch"],
  );
  const tauri = JSON.parse(readFileSync("apps/desktop/src-tauri/tauri.conf.json", "utf8"));
  assert.equal(tauri.identifier, configs[0].identifier);
  assert.equal(new Set(configs.map((config) => config.productName)).size, 3);
  // One shared command would let whichever channel was put on PATH last answer for the others.
  assert.equal(new Set(channels.map(cliCommand)).size, 3);
});

test("the CLI reports the version its app is built with", () => {
  assert.equal(cliVersion({}, "0.1.0"), "0.1.0");
  const passed = JSON.stringify({ version: "9.8.7", identifier: "ai.etoilee.catch.dev" });
  assert.equal(cliVersion({ TAURI_CONFIG: passed }, "0.1.0"), "9.8.7");
  assert.equal(cliVersion({ TAURI_CONFIG: '{"productName":"Catch Dev"}' }, "0.1.0"), "0.1.0");
  assert.equal(cliVersion({ CATCH_RELEASE_VERSION: "1.2.3" }, "0.1.0"), "1.2.3");
});

test("signed release identity and updater feed stay on the same channel", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-channel-"));
  try {
    const channel = "stable";
    const path = join(dir, `${channel}.json`);
    execFileSync(process.execPath, ["scripts/release.mjs", "configure", path], {
      env: {
        ...process.env,
        CATCH_RELEASE_CHANNEL: channel,
        CATCH_RELEASE_VERSION: "0.1.1",
        CATCH_RELEASE_NOTES: "Channel test",
        GITHUB_REPOSITORY: "test/catch",
        CATCH_UPDATER_PUBLIC_KEY: "test-key",
      },
    });
    const config = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(
      config.identifier,
      buildChannel("build", [], { CATCH_RELEASE_CHANNEL: channel }).config.identifier,
    );
    assert.deepEqual(config.plugins.updater.endpoints, [
      `https://github.com/test/catch/releases/latest/download/latest-{{target}}-{{arch}}.json`,
    ]);
    const endpoint = config.plugins.updater.endpoints[0];
    for (const target of targets) {
      const [os, arch] = packages[target].platform.split("-");
      const resolved = endpoint.replace("{{target}}", os).replace("{{arch}}", arch);
      assert.equal(
        resolved,
        `https://github.com/test/catch/releases/latest/download/latest-${packages[target].platform}.json`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runRelease({ channel, command = "publish", tag = "missing" }) {
  const dir = mkdtempSync(join(tmpdir(), "catch-release-"));
  try {
    const callsPath = join(dir, "calls.json");
    // Run the actual release command with all external transports replaced.
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      import childProcess from "node:child_process";
      import { writeFileSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const calls = { requests: [], github: [] };
      const versionTag = "v0.1.1";
      childProcess.execFileSync = (command, args, options) => {
        if (command !== "gh") throw new Error("Unexpected command: " + command);
        calls.github.push(args);
        if (args.includes("repos/test/catch/git/matching-refs/tags/" + versionTag)) {
          if (process.env.CATCH_TEST_TAG === "unavailable") throw new Error("GitHub API unavailable");
          return process.env.CATCH_TEST_TAG === "missing"
            ? "refs/tags/" + versionTag + "-other\\n" : "refs/tags/" + versionTag + "\\n";
        }
        if (args.includes("repos/test/catch/commits/refs/tags/" + versionTag)) {
          return process.env.CATCH_TEST_TAG === "same" ? "build-sha\\n" : "other-sha\\n";
        }
        throw new Error("Unexpected API request: " + args.join(" "));
      };
      syncBuiltinESMExports();
      globalThis.fetch = async (url) => {
        calls.requests.push(String(url));
        throw new Error("Unexpected network access");
      };
      process.argv = [
        process.execPath, "scripts/release.mjs", process.env.CATCH_TEST_COMMAND,
        process.env.CATCH_TEST_ARTIFACTS,
      ];
      try {
        await import("./scripts/release.mjs");
      } finally {
        writeFileSync(process.env.CATCH_TEST_CALLS, JSON.stringify(calls));
      }
    `,
      ],
      {
        env: {
          ...process.env,
          CATCH_RELEASE_CHANNEL: channel,
          CATCH_RELEASE_VERSION: "0.1.1",
          CATCH_RELEASE_NOTES: "Channel test",
          GITHUB_RUN_ID: "1",
          GITHUB_RUN_ATTEMPT: "1",
          CATCH_SOURCE_RUN_ATTEMPT: "1",
          GITHUB_REPOSITORY: "test/catch",
          GITHUB_SHA: "build-sha",
          GH_TOKEN: "test-token",
          CATCH_TEST_COMMAND: command,
          CATCH_TEST_TAG: tag,
          CATCH_TEST_ARTIFACTS: dir,
          CATCH_TEST_CALLS: callsPath,
        },
        encoding: "utf8",
      },
    );
    const calls = JSON.parse(readFileSync(callsPath, "utf8"));
    return { ...calls, status: result.status, stderr: result.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("release configuration cannot publish an internal channel", () => {
  const result = runRelease({ channel: "internal", command: "validate" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Only stable/);
  assert.equal(result.requests.length, 0);
});

test("stable tag preflight only accepts an unused version or a tag pointing at the build", () => {
  const options = { channel: "stable", command: "check-tag" };
  for (const tag of ["missing", "same"]) {
    const calls = runRelease({ ...options, tag });
    assert.equal(calls.status, 0, calls.stderr);
    assert.equal(calls.github.length, tag === "missing" ? 1 : 2);
    assert.equal(calls.requests.length, 0);
  }
  const conflict = runRelease({ ...options, tag: "conflict" });
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /v0\.1\.1 points to other-sha/);
  const unavailable = runRelease({ ...options, tag: "unavailable" });
  assert.equal(unavailable.status, 1);
  assert.match(unavailable.stderr, /GitHub API unavailable/);
});

test("direct stable publication without a staged candidate leaves GitHub Releases unchanged", () => {
  const calls = runRelease({ channel: "stable", tag: "conflict" });
  assert.equal(calls.status, 1);
  assert.match(calls.stderr, /Only the stable Release workflow/);
  assert.equal(calls.requests.length, 0);
  assert.equal(calls.github.length, 0);
});
