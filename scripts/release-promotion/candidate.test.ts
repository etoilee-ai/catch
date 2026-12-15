import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  candidateFiles,
  publicationDecision,
  publicationMarker,
  seal,
  verify,
  verifyCandidates,
  verifyCandidateSet,
} from "./candidate.ts";
import { firstStable, firstWindows, macosTargets, targets, type Target } from "./targets.ts";

import { expected, fixture } from "./test-fixture.ts";

test("every original candidate matches the requested run, version, bundle identity, feed and every SHA", async () => {
  const root = await fixture();
  try {
    const candidates = await verifyCandidates(root, expected, targets);
    assert.equal(candidates.notes, "Reviewed release notes\n- Keep the original artifacts");
    assert.deepEqual(Object.keys(candidates.manifestSha256), [...targets]);
    for (const target of ["macos-aarch64", "windows-x86_64"] as const) {
      const folder = join(root, target);
      for (const name of candidateFiles(target)) {
        const original = readFileSync(join(folder, name));
        writeFileSync(join(folder, name), "changed after smoke testing");
        await assert.rejects(verify(folder, target, expected), /Candidate bytes changed/u);
        writeFileSync(join(folder, name), original);
      }
      const manifest = join(folder, "candidate.json");
      const original = readFileSync(manifest, "utf8");
      for (const change of [
        { schema: 1 },
        { sha: "b".repeat(40) },
        { runId: "124" },
        { attempt: 1 },
        { version: "9.0.0" },
        { schema: 3 },
        { channel: "internal" },
        { target: "macos-x86_64" },
        { identifier: "ai.etoilee.catch.internal" },
        { productName: "Catch Internal" },
        { feed: "https://github.com/another/repo/releases/latest/download/latest-{{target}}-{{arch}}.json" },
        { publicKeySha256: "0".repeat(64) },
        { predecessorVersion: "1.2.1" },
      ]) {
        writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), ...change }));
        await assert.rejects(verify(folder, target, expected));
      }
      writeFileSync(manifest, original);
    }
    await verifyCandidates(root, expected, targets);
    rmSync(join(root, "windows-x86_64"), { recursive: true });
    await verifyCandidateSet(root, expected, macosTargets);
    assert.deepEqual((await verifyCandidates(root, expected, macosTargets)).selectedTargets, macosTargets);
    await assert.rejects(verifyCandidates(root, expected, targets));
    rmSync(join(root, "macos-x86_64"), { recursive: true });
    await assert.rejects(verifyCandidateSet(root, expected, macosTargets));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Replaces a target's smoke report with `change` applied and seals it again. */
function reseal(root: string, target: Target, change: Record<string, unknown>) {
  const folder = join(root, target);
  rmSync(join(folder, "candidate.json"), { force: true });
  const report = JSON.parse(readFileSync(join(folder, "smoke-report.json"), "utf8"));
  writeFileSync(join(folder, "smoke-report.json"), JSON.stringify({ ...report, ...change }));
  return seal(folder, target, expected, "Reviewed release notes\n- Keep the original artifacts");
}

test("failed or incomplete upgrade evidence cannot be sealed as a candidate", async () => {
  const root = await fixture();
  try {
    for (const target of ["macos-aarch64", "windows-x86_64"] as const)
      for (const change of [
        { result: "failed" },
        { fresh: "pending" },
        { restart: "pending" },
        { upgrade: "not-requested" },
        { previousVersion: "1.2.3" },
        { upgrade: firstStable },
        { platform: target === "windows-x86_64" ? "darwin" : "win32" },
        { architecture: target === "windows-x86_64" ? "arm64" : "x64" },
      ])
        await assert.rejects(reseal(root, target, change));
    // Every stable release lists macOS, so a macOS candidate can never skip its upgrade test that way.
    await assert.rejects(reseal(root, "macos-aarch64", { upgrade: firstWindows }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the first Windows candidate records an absent platform feed independently of macOS", async () => {
  const root = await fixture("1.2.2", false);
  try {
    const candidates = await verifyCandidates(root, expected, targets);
    assert.equal(candidates.predecessorVersion, "1.2.2");
    assert.equal(publicationDecision({ version: "1.2.2" }, candidates, "macos-aarch64"), "publish");
    assert.throws(() => publicationDecision({ version: "1.2.4" }, candidates, "macos-aarch64"));
    assert.equal(candidates.predecessors["windows-x86_64"], null);
    assert.equal(publicationDecision(null, candidates, "windows-x86_64"), "publish");
    await assert.rejects(reseal(root, "windows-x86_64", { previousVersion: "1.2.2" }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a changed platform feed blocks promotion, while the same candidate is idempotent", async () => {
  const root = await fixture();
  const bootstrap = await fixture(null);
  try {
    const candidate = await verifyCandidates(root, expected, targets);
    assert.equal(publicationDecision({ version: "1.2.2" }, candidate, "macos-aarch64"), "publish");
    for (const current of [null, { version: "1.2.1" }, { version: "1.2.3" }, { version: "1.2.4" }]) {
      assert.throws(() => publicationDecision(current, candidate, "macos-aarch64"));
    }
    assert.equal(
      publicationDecision(
        { version: expected.version, candidate: publicationMarker(candidate) },
        candidate,
        "macos-aarch64",
      ),
      "already-published",
    );
    assert.throws(() =>
      publicationDecision(
        { version: expected.version, candidate: { ...publicationMarker(candidate), sha: "b".repeat(40) } },
        candidate,
        "macos-aarch64",
      ),
    );
    const first = await verifyCandidates(bootstrap, expected, targets);
    assert.equal(publicationDecision(null, first, "macos-aarch64"), "publish");
    assert.throws(() => publicationDecision({ version: "1.2.2" }, first, "macos-aarch64"));
    // Each target can pass independently yet have observed a different stable predecessor.
    for (const target of ["macos-x86_64", "windows-x86_64"] as const) {
      await reseal(root, target, { previousVersion: "1.2.1" });
      const divergent = await verifyCandidates(root, expected, targets);
      assert.equal(publicationDecision({ version: "1.2.1" }, divergent, target), "publish");
      assert.throws(() => publicationDecision({ version: "1.2.2" }, divergent, target));
      await reseal(root, target, { previousVersion: "1.2.2" });
    }
    await verifyCandidates(root, expected, targets);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bootstrap, { recursive: true, force: true });
  }
});
