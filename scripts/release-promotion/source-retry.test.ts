import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { verifiedRelease } from "./candidate.ts";
import { dispatch, fixture } from "./test-fixture.ts";

test("a retry can publish one tested build of this dispatch, never a different source or target set", async () => {
  const root = await fixture();
  try {
    for (const attempt of ["2", "3"]) {
      const candidate = await verifiedRelease(root, { ...dispatch, GITHUB_RUN_ATTEMPT: attempt });
      assert.equal(candidate.attempt, 2);
    }
    for (const change of [
      { GITHUB_REF: "refs/heads/topic" },
      { GITHUB_WORKFLOW_REF: "example/catch/.github/workflows/ci.yml@refs/heads/main" },
      { GITHUB_EVENT_NAME: "pull_request" },
      { GITHUB_EVENT_NAME: "schedule" },
      { GITHUB_RUN_ID: "124" },
      { GITHUB_RUN_ATTEMPT: "1" },
      { GITHUB_SHA: "b".repeat(40) },
      { CATCH_SOURCE_RUN_ATTEMPT: "3" },
      { CATCH_RELEASE_CHANNEL: "internal" },
      { CATCH_BUILD_WINDOWS: "false" },
      { CATCH_BUILD_WINDOWS: "" },
      { CATCH_RELEASE_NOTES: "new notes" },
    ])
      await assert.rejects(verifiedRelease(root, { ...dispatch, ...change }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
