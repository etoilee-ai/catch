import assert from "node:assert/strict";
import test from "node:test";
import { cliVersion, cliVersions } from "./versions.ts";

const contract = { pins: { cli: { "claude-code": "2.1.330", codex: "0.171.0" } } };

test("CI uses reviewed pins and nightly probes both official release channels", () => {
  assert.deepEqual(cliVersions("reviewed", contract), { claude: "2.1.330", codex: "0.171.0" });
  assert.deepEqual(cliVersions("latest", contract), { claude: "latest", codex: "latest" });
  assert.deepEqual(cliVersions("preview", contract), { claude: "next", codex: "alpha" });
  assert.throws(() => cliVersions("arbitrary", contract), /mode must be/);
  assert.throws(() => cliVersions("reviewed", {}), /exact/);
  assert.throws(() => cliVersions("reviewed", { pins: { cli: { "claude-code": "latest" } } }), /exact/);
});

test("Docker install arguments cannot select arbitrary packages, URLs, ranges or tags", () => {
  assert.equal(cliVersion("latest", "next"), "latest");
  assert.equal(cliVersion("2.1.330"), "2.1.330");
  assert.equal(cliVersion("next", "next"), "next");
  assert.equal(cliVersion("alpha", "alpha"), "alpha");
  assert.throws(() => cliVersion("next", "alpha"), /exact/);
  assert.throws(() => cliVersion("alpha", "next"), /exact/);
  assert.throws(
    () => cliVersions("reviewed", { pins: { cli: { "claude-code": "next", codex: "alpha" } } }),
    /exact/,
  );
  for (const invalid of [
    null,
    "",
    "beta",
    "^2.1.330",
    "npm:other@1.0.0",
    "https://example.com/pkg",
    "file:/tmp/pkg",
    "1.2.3 --registry evil",
    "01.2.3",
    "1.2.3\n",
    "1.2.3 ",
    "1.2.3\nlatest",
  ])
    assert.throws(() => cliVersion(invalid, "alpha"), /exact/);
});
