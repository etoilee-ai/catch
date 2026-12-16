import assert from "node:assert/strict";
import { sealPlan } from "./release-plan.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const source = { repository: "example/catch", runId: "123", sha: "a".repeat(40) };
const cli = fileURLToPath(new URL("release-inputs.ts", import.meta.url));

function resolve(changes: NodeJS.ProcessEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), "catch-release-inputs-"));
  const output = join(root, "output");
  const environment = join(root, "environment");
  const summary = join(root, "summary");
  writeFileSync(output, "");
  writeFileSync(environment, "");
  writeFileSync(summary, "");
  try {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      import childProcess from "node:child_process";
      import { writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { syncBuiltinESMExports } from "node:module";
      const calls = [];
      childProcess.execFileSync = (command, args) => {
        calls.push([command, ...args]);
        if (command === "gh" && args[0] === "run") {
          if (process.env.TEST_DOWNLOAD_FAIL) throw new Error("artifact download failed");
          writeFileSync(join(args.at(-1), "inputs.json"), process.env.TEST_SAVED);
          return "";
        }
        if (command === "gh" && args.some((arg) => arg.includes("/attempts/"))) {
          const previous = Number(args.find((arg) => arg.includes("/attempts/")).split("/attempts/")[1].split("/")[0]);
          return JSON.stringify([{jobs: process.env.TEST_RECOVERABLE ? [{name:"Require a checked main commit",run_id:123,run_attempt:previous,head_sha:process.env.GITHUB_SHA,steps:[{name:"Check CI for this commit",conclusion:"failure"},{name:"Resolve the version and release notes, retaining them on retries",conclusion:process.env.TEST_PRIOR_NOTES ?? "skipped"}]}] : []}]);
        }
        if (process.env.TEST_SAVED) throw new Error("Retry must only restore saved inputs");
        if (command === "gh" && args.some((arg) => arg.includes("/git/matching-refs/tags/"))) {
          const tag = args.find((arg) => arg.includes("/git/matching-refs/tags/")).split("/tags/")[1];
          return process.env.TEST_TAG_CONFLICT && tag === "v0.1.9" ? "refs/tags/" + tag : "";
        }
        if (command === "gh" && args.some((arg) => arg.includes("/commits/refs/tags/"))) return "b".repeat(40);
        if (command === "gh" && args.some((arg) => arg.includes("/commits/"))) return JSON.stringify([[{number:123,title:"Fix updates",body:"修复更新重试",html_url:"https://github.com/example/catch/pull/123",merged_at:"2026-11-28"}]]);
        if (command === "gh") return "v0.1.7\\nv0.1.6\\nnightly-2026-11-27";
        if (command === "git") return args[0] === "log" && !process.env.TEST_NO_COMMITS ? ${JSON.stringify(source.sha + "\tFix updates (#123); Keep $HOME and `code` literal")} : "";
        throw new Error("Unexpected command");
      };
      syncBuiltinESMExports();
      globalThis.fetch = async (url, init) => {
        if (process.env.TEST_SAVED) throw new Error("Retry must not read changing feeds");
        if (String(url).endsWith("/responses")) {
          calls.push(["model"]);
          if (process.env.TEST_MANUAL) throw new Error("Manual notes must not call the model");
          const body = JSON.parse(init.body);
          if (body.store !== false || body.model !== "fixture-model") throw new Error("Invalid Responses request");
          const summary = {items:[{title:"更新重试",titleEn:"Retry updates",textEn:"Retry after a failure.",text:"修复更新检查与重试，保留 $HOME 和 ` +
          "`code`" +
          ` 字面内容。",commits:[process.env.TEST_INVALID ? "unknown" : process.env.GITHUB_SHA]}],excluded:[]};
          if (process.env.TEST_EXCLUDED) { summary.items = []; summary.excluded = [{sha:process.env.GITHUB_SHA,reason:"仅调整测试和构建流程，没有用户可见改动"}]; }
          if (process.env.TEST_EMPTY_INVALID) { summary.items = []; summary.excluded = []; }
          return Response.json({id:"resp_fixture",model:"fixture-model",status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify(summary)}]}]});
        }
        return Response.json(JSON.parse(process.env.TEST_FEED ?? '{"version":"0.1.8"}'));
      };
      try { await import(${JSON.stringify(cli)}); }
      finally { writeFileSync(join(process.env.RUNNER_TEMP, "calls"), JSON.stringify(calls)); }
    `,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_REPOSITORY: source.repository,
          GITHUB_RUN_ID: source.runId,
          GITHUB_SHA: source.sha,
          GITHUB_RUN_ATTEMPT: "1",
          GITHUB_EVENT_NAME: "schedule",
          RUNNER_TEMP: root,
          GITHUB_OUTPUT: output,
          GITHUB_ENV: environment,
          GITHUB_STEP_SUMMARY: summary,
          CATCH_RELEASE_VERSION: "",
          CATCH_RELEASE_NOTES: "",
          RELEASE_NOTES_API_KEY: "fixture-only-key",
          RELEASE_NOTES_BASE_URL: "https://api.example.test/v1",
          RELEASE_NOTES_MODEL: "fixture-model",
          ...changes,
        },
      },
    );
    return {
      ...result,
      output: readFileSync(output, "utf8"),
      environment: readFileSync(environment, "utf8"),
      summary: readFileSync(summary, "utf8"),
      calls: JSON.parse(readFileSync(join(root, "calls"), "utf8")) as string[][],
      plan:
        result.status === 0
          ? JSON.parse(readFileSync(join(root, "release-inputs", "inputs.json"), "utf8"))
          : null,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the scheduled entry point freezes the next patch and bilingual grouped notes for all downstream jobs", () => {
  const result = resolve();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.plan.version, "0.1.9");
  assert.match(result.output, /publish=true\n/u);
  assert.match(result.plan.notes, /修复更新检查与重试/u);
  assert.equal(result.plan.evidence.baseTag, "v0.1.7");
  assert.equal(result.plan.evidence.sources[0].prs[0].number, 123);
  assert.equal(result.plan.evidence.generation.protocol, "responses");
  assert.equal(result.calls.filter((call) => call[0] === "model").length, 1);
  assert.match(result.output, /version<<[^\n]+\n0\.1\.9\n/u);
  assert.match(result.environment, /CATCH_RELEASE_VERSION<<[^\n]+\n0\.1\.9\n/u);
  assert.ok(result.environment.includes("$HOME 和 \\`code\\` 字面内容"));
  assert.match(result.plan.notes, /\*\*更新重试\*\*/u);
  assert.ok(result.plan.notes.includes("### English\n\n- **Retry updates**"));
  assert.ok(result.environment.includes(result.plan.notes));
  assert.ok(result.output.includes(result.plan.notes));
  assert.equal(result.plan.evidence.summary.items[0].title, "更新重试");
  assert.ok(result.calls.some((call) => call.includes(`v0.1.7..${source.sha}`)));
  const retry = resolve({
    GITHUB_RUN_ATTEMPT: "2",
    TEST_SAVED: JSON.stringify(result.plan),
    CATCH_RELEASE_NOTES: "Changed manual input",
  });
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(retry.plan, result.plan);
  assert.equal(retry.calls.length, 1);
});

test("explicit manual inputs override defaults and reruns restore original inputs without new allocation", () => {
  const manual = resolve({ CATCH_RELEASE_VERSION: "1.2.3", CATCH_RELEASE_NOTES: "Reviewed\n- Details" });
  assert.equal(manual.status, 0, manual.stderr);
  assert.deepEqual(manual.calls, []);
  assert.equal(manual.plan.notes, "Reviewed\n- Details");
  const saved = sealPlan({
    ...source,
    version: "0.1.9",
    notes: "Original notes",
    evidence: { kind: "manual" },
  });
  const retry = resolve({ GITHUB_RUN_ATTEMPT: "2", TEST_SAVED: JSON.stringify(saved) });
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(retry.plan, saved);
  assert.equal(retry.calls.length, 1);
  const mismatch = resolve({
    GITHUB_RUN_ATTEMPT: "2",
    TEST_SAVED: JSON.stringify({ ...saved, sha: "b".repeat(40) }),
  });
  assert.notEqual(mismatch.status, 0);
  assert.equal(mismatch.output, "");
  for (const feed of ["null", '{"version":"bad"}']) {
    const invalid = resolve({ TEST_FEED: feed });
    assert.notEqual(invalid.status, 0);
    assert.equal(invalid.output, "");
  }
});

test("a retry with unavailable inputs explains how to recover without reallocating a version", () => {
  const failed = resolve({ GITHUB_RUN_ATTEMPT: "2", TEST_DOWNLOAD_FAIL: "true" });
  assert.notEqual(failed.status, 0);
  assert.equal(failed.output, "");
  assert.equal(failed.calls.length, 2);
  assert.match(failed.stderr, /Start a new Release workflow run/u);
});

test("manual notes bypass missing API configuration; invalid model output publishes no inputs", () => {
  const manual = resolve({
    CATCH_RELEASE_NOTES: "Reviewed manual notes",
    RELEASE_NOTES_API_KEY: "",
    RELEASE_NOTES_MODEL: "",
    RELEASE_NOTES_BASE_URL: "",
    TEST_MANUAL: "1",
  });
  assert.equal(manual.status, 0, manual.stderr);
  assert.equal(manual.plan.evidence.kind, "manual");
  assert.ok(!manual.calls.some((call) => call[0] === "model" || call[0] === "git"));
  const invalid = resolve({ TEST_INVALID: "1" });
  assert.notEqual(invalid.status, 0);
  assert.equal(invalid.output, "");
  assert.equal(invalid.environment, "");
});

test("a rerun may allocate its first inputs only when every earlier CI gate skipped resolution", () => {
  const recovered = resolve({ GITHUB_RUN_ATTEMPT: "2", TEST_DOWNLOAD_FAIL: "1", TEST_RECOVERABLE: "1" });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(recovered.plan.version, "0.1.9");
  assert.match(recovered.output, /created=true/u);
});

test("a missing artifact never permits replacing a previous model attempt or an expired seal", () => {
  for (const prior of ["success", "failure", "cancelled"]) {
    const result = resolve({
      GITHUB_RUN_ATTEMPT: "3",
      TEST_DOWNLOAD_FAIL: "1",
      TEST_RECOVERABLE: "1",
      TEST_PRIOR_NOTES: prior,
    });
    assert.notEqual(result.status, 0);
    assert.ok(!result.calls.some((call) => call[0] === "model"));
    assert.equal(result.output, "");
  }
});

test("invalid versions and conflicting release tags fail before a paid model request", () => {
  for (const changes of [
    { CATCH_RELEASE_VERSION: "0.01.9" },
    { CATCH_RELEASE_VERSION: "0.1.9", TEST_TAG_CONFLICT: "stable" },
  ]) {
    const result = resolve(changes);
    assert.notEqual(result.status, 0);
    assert.ok(
      !result.calls.some((call) => call[0] === "model"),
      "version and tag eligibility must precede paid summary generation",
    );
  }
});

test("a scheduled run with no new commits skips packaging without calling the model", () => {
  const result = resolve({ TEST_NO_COMMITS: "1", RELEASE_NOTES_API_KEY: "" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /publish=false\n/u);
  assert.match(result.summary, /no new commits/u);
  assert.doesNotMatch(result.output, /version<</u);
  assert.equal(result.environment, "");
  assert.ok(!result.calls.some((call) => call[0] === "model"));
  const retry = resolve({ GITHUB_RUN_ATTEMPT: "2", TEST_SAVED: JSON.stringify(result.plan) });
  assert.equal(retry.status, 0, retry.stderr);
  assert.match(retry.output, /publish=false\n/u);
  assert.deepEqual(retry.plan, result.plan);
  assert.equal(retry.calls.length, 1);
});

test("a scheduled run skips a fully excluded summary and preserves that decision on retry", () => {
  const result = resolve({ TEST_EXCLUDED: "1" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /publish=false\n/u);
  assert.match(result.summary, /no user-facing changes/u);
  assert.equal(result.plan.evidence.summary.excluded.length, 1);
  assert.equal(result.calls.filter((call) => call[0] === "model").length, 1);
  assert.equal(result.environment, "");
  const retry = resolve({ GITHUB_RUN_ATTEMPT: "2", TEST_SAVED: JSON.stringify(result.plan) });
  assert.equal(retry.status, 0, retry.stderr);
  assert.match(retry.output, /publish=false\n/u);
  assert.equal(retry.calls.length, 1);
  assert.deepEqual(retry.plan, result.plan);
});

test("manual runs can deliberately publish unchanged packages or fully excluded summaries", () => {
  for (const fixture of [{ TEST_NO_COMMITS: "1" }, { TEST_EXCLUDED: "1" }]) {
    const result = resolve({ ...fixture, GITHUB_EVENT_NAME: "workflow_dispatch" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.output, /publish=true\n/u);
    assert.match(result.output, /version<</u);
  }
});

test("an incomplete empty model summary fails instead of being treated as an intentional skip", () => {
  const result = resolve({ TEST_EMPTY_INVALID: "1" });
  assert.notEqual(result.status, 0);
  assert.equal(result.output, "");
  assert.equal(result.environment, "");
});
