import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyReleaseTag } from "./release-tag.ts";
const source = { repository: "owner/repo", sha: "a".repeat(40) };

test("exact release tags are peeled to their source commit before accepting an existing version", () => {
  const calls: string[][] = [];
  verifyReleaseTag(source, "v0.1.9", (_command, args) => {
    calls.push(args);
    return calls.length === 1 ? "refs/tags/v0.1.9" : source.sha;
  });
  assert.equal(calls[1][1], "repos/owner/repo/commits/refs/tags/v0.1.9");
  assert.throws(
    () =>
      verifyReleaseTag(source, "v0.1.9", (_command, args) =>
        args.includes("--paginate") ? "refs/tags/v0.1.9" : "b".repeat(40),
      ),
    /built from/u,
  );
});

test("a matching ref prefix does not count as the requested release tag", () => {
  let calls = 0;
  verifyReleaseTag(source, "v0.1.9", () => {
    calls++;
    return "refs/tags/v0.1.90";
  });
  assert.equal(calls, 1);
});
