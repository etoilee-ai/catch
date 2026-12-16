import assert from "node:assert/strict";
import { test } from "node:test";
import { nextPatch, readPublishedVersions, sealPlan, validatePlan } from "./release-plan.ts";

const source = { repository: "example/catch", runId: "123", sha: "a".repeat(40) };

test("the default increments the patch of the greatest published or withdrawn version", () => {
  assert.equal(nextPatch(["v0.1.9-internal", "v0.1.10", "nightly-2026-11-27"], []), "0.1.11");
  assert.equal(nextPatch(["v0.1.7", "v0.1.10"], [{ version: "0.1.8" }]), "0.1.11");
  assert.equal(nextPatch(["v0.9.99", "v1.0.0-internal"], []), "0.9.100");
  assert.equal(nextPatch([], [{ version: "0.1.8" }, { version: "0.1.9" }]), "0.1.10");
  assert.throws(() => nextPatch(["nightly-2026-11-27"], []), /explicit version/u);
  for (const feed of [{}, { version: "garbage" }, null])
    assert.throws(() => nextPatch([], [feed]), /version/u);
});

test("version selection reads only stable feeds for every platform, accepting only missing feeds", async () => {
  const paths: string[] = [];
  const request: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    paths.push(path);
    return path.endsWith("/latest-windows-x86_64.json")
      ? Response.json({ version: "0.2.4" })
      : new Response(null, { status: 404 });
  };
  const feeds = await readPublishedVersions("example/catch", request);
  assert.equal(paths.length, 3);
  assert.ok(paths.every((path) => path.startsWith("/example/catch/releases/latest/download/")));
  assert.ok(paths.includes("/example/catch/releases/latest/download/latest-darwin-aarch64.json"));
  assert.equal(nextPatch(["v0.1.7"], feeds), "0.2.5");
  for (const status of [401, 403, 500])
    await assert.rejects(
      readPublishedVersions("example/catch", async () => new Response(null, { status })),
      /HTTP/u,
    );
  await assert.rejects(readPublishedVersions("http://updates.example.test", request));
});

test("a rerun keeps its frozen version and notes bound to the original repository, run and commit", () => {
  const plan = sealPlan({
    ...source,
    version: "0.1.8",
    notes: "Fix updates\n- Keep original notes",
    evidence: { kind: "manual" },
  });
  assert.deepEqual(validatePlan(plan, source), plan);
  for (const change of [
    { runId: "124" },
    { sha: "b".repeat(40) },
    { repository: "other/repo" },
    { version: "0.01.8" },
    { notes: "" },
    { version: "0.1.9" },
    { evidence: { kind: "generated" } },
    { digest: "wrong" },
  ])
    assert.throws(() => validatePlan({ ...plan, ...change }, source), /release inputs/u);
});

test("generated artifacts bind the version, baseline, notes and complete PR evidence", async () => {
  const { generatedNotes } = await import("./notes-record.ts");
  const sources = [
    {
      sha: source.sha,
      title: "Fix updates",
      prs: [
        {
          number: 12,
          title: "Fix",
          body: "修复更新检查",
          url: `https://github.com/${source.repository}/pull/12`,
        },
      ],
    },
  ];
  const result = {
    summary: {
      items: [
        {
          title: "更新检查",
          titleEn: "Update checks",
          textEn: "Fixed update checks.",
          text: "修复更新检查。",
          commits: [source.sha],
        },
      ],
      excluded: [],
    },
    generation: {
      protocol: "responses" as const,
      baseUrl: "https://api.example.test/v1",
      model: "fixture",
      responseId: "resp_fixture",
      responseModel: "fixture",
      promptVersion: 3,
    },
  };
  const generated = generatedNotes(source.repository, source.sha, "0.1.8", "v0.1.7", sources, result);
  const plan = sealPlan({ ...source, version: "0.1.8", ...generated });
  assert.equal(
    plan.notes,
    "## 0.1.8\n\n### 简体中文\n\n- **更新检查**：修复更新检查。\n\n### English\n\n- **Update checks**: Fixed update checks\\.",
  );
  const v2 = sealPlan({
    ...plan,
    notes: "## 0.1.8\n\n- **更新检查**：修复更新检查。",
    evidence: {
      kind: "generated",
      baseTag: "v0.1.7",
      sources,
      summary: {
        items: [{ title: "更新检查", text: "修复更新检查。", commits: [source.sha] }],
        excluded: [],
      },
      generation: { ...result.generation, promptVersion: 2 },
    },
  });
  assert.deepEqual(validatePlan(JSON.parse(JSON.stringify(v2)), source), v2);
  assert.throws(() => sealPlan({ ...plan, notes: v2.notes }), /release inputs/u);
  assert.deepEqual(plan.evidence, {
    kind: "generated",
    baseTag: "v0.1.7",
    sources,
    ...result,
  });
  assert.deepEqual(validatePlan(JSON.parse(JSON.stringify(plan)), source), plan);
  const legacySummary = { items: [{ text: "修复更新检查。", commits: [source.sha] }], excluded: [] };
  assert.throws(
    () =>
      sealPlan({
        ...plan,
        evidence: {
          ...plan.evidence,
          kind: "generated",
          baseTag: "v0.1.7",
          sources,
          summary: legacySummary,
          generation: result.generation,
        },
      }),
    /summary/u,
  );
  for (const footer of [
    "",
    `\n\n[查看完整变更](https://github.com/${source.repository}/compare/v0.1.7...${source.sha})`,
  ]) {
    const legacy = sealPlan({
      ...plan,
      notes: `## 0.1.8\n\n- 修复更新检查。${footer}`,
      evidence: {
        ...generated.evidence,
        kind: "generated",
        baseTag: "v0.1.7",
        sources,
        summary: legacySummary,
        generation: { ...result.generation, promptVersion: 1 },
      },
    });
    assert.deepEqual(validatePlan(JSON.parse(JSON.stringify(legacy)), source), legacy);
  }
  for (const field of ["version", "notes", "evidence"]) {
    const changed = structuredClone(plan) as unknown as Record<string, unknown>;
    changed[field] =
      field === "version"
        ? "0.1.9"
        : field === "notes"
          ? "篡改摘要"
          : { ...generated.evidence, baseTag: "v0.1.6" };
    assert.throws(() => validatePlan(changed, source), /release inputs/u);
  }
  assert.throws(() => sealPlan({ ...source, version: "0.1.9", ...generated }), /release inputs/u);
});

test("a release without commits can restore the original single-language empty summary", () => {
  const plan = sealPlan({
    ...source,
    version: "0.1.8",
    notes: "## 0.1.8\n\n本次没有面向用户的功能变更。",
    evidence: {
      kind: "generated",
      baseTag: "v0.1.7",
      sources: [],
      summary: { items: [], excluded: [] },
      generation: null,
    },
  });
  assert.deepEqual(validatePlan(JSON.parse(JSON.stringify(plan)), source), plan);
});
