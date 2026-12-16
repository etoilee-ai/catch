import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { downloadCache, findCache } from "./windows-rust-cache.ts";

const name = "windows-rust-deps-v1-test";
const expires = Date.parse("2027-01-01");
const source = { id: 32, head_branch: "main", head_sha: "source", repository_id: 7, head_repository_id: 7 };
const artifact = {
  id: 43,
  name,
  expired: false,
  expires_at: new Date(expires).toISOString(),
  digest: `sha256:${"a".repeat(64)}`,
  workflow_run: source,
};
const seed = {
  path: ".github/workflows/windows-rust-cache.yml",
  event: "push",
  status: "completed",
  conclusion: "success",
  head_sha: source.head_sha,
};

test("main refreshes the Windows archive when a hashed Cargo input changes", () => {
  const producer = readFileSync(new URL(`../${seed.path}`, import.meta.url), "utf8");
  const push = producer.split("\n  push:\n")[1]?.split(/\n  \w/u)[0];
  assert.ok(push, "Refresh Windows dependencies on push (docs/testing.md#windows-validation)");
  assert.match(push, /branches: \[main\]/u);
  const inputs = producer.match(/hashFiles\((.+)\)/u)?.[1];
  assert.ok(inputs);
  const paths = [...push.matchAll(/^      - (.+)$/gmu)].map((match) => match[1].replaceAll('"', ""));
  assert.deepEqual(paths.sort(), [...inputs.matchAll(/'([^']+)'/gu)].map((match) => match[1]).sort());
});

test("the Windows archive warms the installer and smoke peer with matching Cargo inputs", () => {
  const producer = readFileSync(new URL(`../${seed.path}`, import.meta.url), "utf8");
  const consumer = readFileSync(
    new URL("../.github/workflows/windows-validation.yml", import.meta.url),
    "utf8",
  );
  for (const key of ["CACHE_INPUTS", "CARGO_INCREMENTAL", "CARGO_PROFILE_DEV_DEBUG"]) {
    const setting = new RegExp(`^ +${key}: (.+)$`, "mu");
    const expected = consumer.match(setting)?.[1];
    assert.ok(expected, `Missing ${key} in Windows validation (docs/testing.md#windows-validation)`);
    assert.equal(producer.match(setting)?.[1], expected, `Mismatched Windows archive input ${key}`);
  }
  const desktop = consumer.split("\n  desktop-windows:\n")[1];
  const toolchain = desktop.indexOf("rustc -vV");
  assert.ok(
    toolchain >= 0 &&
      toolchain < desktop.indexOf("node scripts/windows-rust-cache.ts restore") &&
      toolchain < desktop.indexOf("cargo fetch --locked"),
    "Install the pinned toolchain before restore and fetch can race rustup on a fresh Windows runner",
  );
  const peer = consumer.match(/cargo build .+--bin catch-fake-acp-agent/u)?.[0];
  assert.ok(peer);
  const archive = producer.indexOf("node scripts/windows-rust-cache.ts archive");
  assert.ok(
    archive > 0 && producer.slice(0, archive).includes(peer),
    "Build the smoke peer before archiving",
  );
});

test("Windows dependencies come from an exact match from the successful main seed workflow", async () => {
  const locations: string[] = [];
  const result = await findCache(
    async (path) => {
      locations.push(path);
      if (path.startsWith("/actions/artifacts?")) {
        return Response.json({
          artifacts: [
            { ...artifact, workflow_run: { ...source, head_repository_id: 8 } },
            { ...artifact, workflow_run: { ...source, head_branch: "pull-request" } },
            { ...artifact, expired: true },
            { ...artifact, expires_at: new Date(expires - 2).toISOString() },
            { ...artifact, name: "other-toolchain" },
            { ...artifact, digest: "" },
            { ...artifact, workflow_run: { ...source, id: 30 } },
            { ...artifact, workflow_run: { ...source, id: 31 } },
            artifact,
          ],
        });
      }
      if (path === "/actions/runs/30") return Response.json({ ...seed, path: ".github/workflows/ci.yml" });
      if (path === "/actions/runs/31") return Response.json({ ...seed, conclusion: "failure" });
      return Response.json(seed);
    },
    name,
    7,
    expires - 1,
  );
  assert.deepEqual(result, artifact);
  assert.deepEqual(locations, [
    `/actions/artifacts?name=${name}&per_page=20`,
    "/actions/runs/30",
    "/actions/runs/31",
    "/actions/runs/32",
  ]);
});

test("the Windows dependency lookup works on a cold repository and reports API errors", async () => {
  assert.equal(await findCache(async () => Response.json({ artifacts: [] }), name, 7, 0), undefined);
  await assert.rejects(
    findCache(async () => new Response(null, { status: 403 }), name, 7, 0),
    /HTTP 403/,
  );
});

test("only a ZIP matching the GitHub artifact digest is eligible for restore", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "catch-rust-cache-test-"));
  try {
    const zip = join(scratch, "archive.zip");
    const body = "artifact payload";
    const request = async (path: string) => {
      assert.equal(path, "/actions/artifacts/43/zip");
      return new Response(body);
    };
    await assert.rejects(downloadCache(request, artifact, zip), /checksum mismatch/);
    const digest = `sha256:${createHash("sha256").update(body).digest("hex")}`;
    await downloadCache(request, { ...artifact, digest }, zip);
    assert.equal(readFileSync(zip, "utf8"), body);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
