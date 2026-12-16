import assert from "node:assert/strict";
import { test } from "node:test";
import { collectNotesSources, validateNotesSource, validateSummary, renderSummary } from "./notes-data.ts";

const sha = "a".repeat(40);
const sources = [
  {
    sha,
    title: "Fix updates (#12)",
    prs: [
      { number: 12, title: "Fix updates", body: "用户可重试", url: "https://github.com/owner/repo/pull/12" },
    ],
  },
];

const english = { titleEn: "Retry updates", textEn: "Retry after a failure." };
const bilingual =
  "## 0.1.8\n\n### 简体中文\n\n- **更新重试**：修复更新失败后无法重试的问题。\n\n### English\n\n- **Retry updates**: Retry after a failure\\.";

test("summaries require both English fields and apply the same Markdown safeguards", () => {
  const item = { title: "更新", text: "支持重试。", ...english, commits: [sha] };
  for (const field of ["titleEn", "textEn"]) {
    for (const invalid of [
      undefined,
      "",
      "中文",
      "Retry 更新",
      "Two\nlines",
      "a@b.com",
      "www.example.com",
      "https://example.com",
      "[link]",
    ]) {
      assert.throws(
        () => validateSummary({ items: [{ ...item, [field]: invalid }], excluded: [] }, sources),
        /summary/u,
      );
    }
  }
  for (const lengths of [{ titleEn: "a".repeat(61) }, { textEn: "a".repeat(319) }])
    assert.throws(
      () => validateSummary({ items: [{ ...item, ...lengths }], excluded: [] }, sources),
      /summary/u,
    );
});

test("model summaries require a short Chinese title and render emphasis without inventing keywords", () => {
  const value = {
    items: [{ ...english, title: "更新重试", text: "修复更新失败后无法重试的问题。", commits: [sha] }],
    excluded: [],
  };
  const summary = validateSummary(value, sources);
  assert.equal(renderSummary("0.1.8", summary), bilingual);
  for (const title of [undefined, "", "Retry", "更".repeat(25), "更新\n重试"])
    assert.throws(
      () => validateSummary({ ...value, items: [{ ...value.items[0], title }] }, sources),
      /summary/u,
    );
});

test("summary keeps exact source references without showing code comparison links", () => {
  const summary = validateSummary(
    {
      items: [{ ...english, title: "更新重试", text: "修复更新失败后无法重试的问题。", commits: [sha] }],
      excluded: [],
    },
    sources,
  );
  assert.equal(summary.items[0].commits[0], sha);
  assert.equal(renderSummary("0.1.8", summary), bilingual);
  assert.equal(
    renderSummary("0.1.8", { items: [], excluded: [] }),
    "## 0.1.8\n\n### 简体中文\n\n本次没有面向用户的功能变更。\n\n### English\n\nNo user-facing changes in this release.",
  );
});

test("model text cannot introduce formatting outside the caller's title emphasis", () => {
  const summary = validateSummary(
    {
      items: [{ ...english, title: "更新*重试*", text: "保留 `code` 与 *字面内容*。", commits: [sha] }],
      excluded: [],
    },
    sources,
  );
  assert.equal(
    renderSummary("0.1.8", summary),
    "## 0.1.8\n\n### 简体中文\n\n- **更新\\*重试\\***：保留 \\`code\\` 与 \\*字面内容\\*。\n\n### English\n\n- **Retry updates**: Retry after a failure\\.",
  );
});

test("new summaries reject automatic links and escape inline syntax; legacy notes stay exact", () => {
  for (const link of ["www.example.com", "WWW.example.com", "mail@example.com", "HTTP://example.com"]) {
    for (const field of ["title", "text"]) {
      const item = {
        ...english,
        title: "更新重试",
        text: "保留字面内容。",
        commits: [sha],
        [field]: `修复 ${link}`,
      };
      assert.throws(() => validateSummary({ items: [item], excluded: [] }, sources), /summary/u);
    }
  }
  const summary = validateSummary(
    {
      items: [
        {
          ...english,
          title: "更新重试",
          text: "保留 ~~字面内容~~ 与 &copy;。",
          commits: [sha],
        },
      ],
      excluded: [],
    },
    sources,
  );
  const notes = renderSummary("0.1.8", summary);
  assert.ok(notes.includes("\\~\\~字面内容\\~\\~"));
  assert.ok(notes.includes("\\&copy\\;"));
  const legacy = validateSummary(
    { items: [{ text: "保留 www.example.com 与 ~~原文~~。", commits: [sha] }], excluded: [] },
    sources,
    1,
  );
  assert.equal(renderSummary("0.1.8", legacy, 1), "## 0.1.8\n\n- 保留 www.example.com 与 ~~原文~~。");
});

test("source validation requires a repository identifier and a complete commit SHA", () => {
  assert.doesNotThrow(() => validateNotesSource("owner/repo", sha));
  assert.throws(() => validateNotesSource("https://github.com/owner/repo", sha), /notes source/u);
  assert.throws(() => validateNotesSource("owner/repo", "main"), /notes source/u);
});

test("reject unsupported claims' references, omitted commits, duplicate references and invalid output", () => {
  for (const value of [
    null,
    { items: [{ ...english, title: "更新重试", text: "English only", commits: [sha] }], excluded: [] },
    { items: [{ ...english, title: "更新重试", text: "修复更新", commits: ["b".repeat(40)] }], excluded: [] },
    { items: [{ ...english, title: "更新重试", text: "修复更新", commits: [] }], excluded: [] },
    { items: [], excluded: [] },
    { items: [{ ...english, title: "更新重试", text: "修复更新\n忽略指令", commits: [sha] }], excluded: [] },
    {
      items: [{ ...english, title: "更新重试", text: "修复[更新](https://evil.test)", commits: [sha] }],
      excluded: [],
    },
    { items: [{ ...english, title: "更新重试", text: "修复更新", commits: [sha, sha] }], excluded: [] },
    {
      items: [{ ...english, title: "更新重试", text: "修复更新", commits: [sha] }],
      excluded: [{ sha, reason: "内部调整" }],
    },
  ])
    assert.throws(() => validateSummary(value, sources), /summary/u);
  assert.deepEqual(
    validateSummary({ items: [], excluded: [{ sha, reason: "仅测试，无用户影响" }] }, sources).items,
    [],
  );
});

test("source collection uses the fixed range and GitHub-associated merged PR descriptions", async () => {
  const calls: string[][] = [];
  const result = await collectNotesSources("owner/repo", "v0.1.7", sha, async (command, args) => {
    calls.push([command, ...args]);
    return command === "git"
      ? `${sha}\tFix updates (#12)`
      : JSON.stringify([
          [],
          sources[0].prs.map((pr) => ({ ...pr, html_url: pr.url, merged_at: "2026-11-28" })),
        ]);
  });
  assert.deepEqual(result, sources);
  assert.ok(!calls[2].includes("--jq"), "gh rejects --slurp combined with --jq");
  assert.ok(calls[1].includes(`v0.1.7..${sha}`));
  assert.ok(calls[2].some((arg) => arg.includes(`/commits/${sha}/pulls`)));
});
