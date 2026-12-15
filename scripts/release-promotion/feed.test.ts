import assert from "node:assert/strict";
import { test } from "node:test";
import { download, stableFeed, updateUrl, assetUrl, feedName } from "./feed-address.ts";
import { boundedText, feedByteLimit, older, serialize, validateFeed, type Feed } from "./feed.ts";

test("GitHub Latest can redirect to a versioned asset and the GitHub CDN without credentials", async () => {
  const feed = stableFeed("example/catch", "macos-aarch64");
  const tag = assetUrl("example/catch", "1.0.0", feedName("macos-aarch64"));
  const cdn = "https://release-assets.githubusercontent.com/asset";
  const seen: string[] = [];
  const response = await download(feed, async (input, init) => {
    assert.equal(init?.redirect, "manual");
    assert.equal(init?.headers, undefined);
    seen.push(String(input));
    if (String(input) === feed.href) return Response.redirect(tag, 302);
    if (String(input) === tag.href) return Response.redirect(cdn, 302);
    return new Response("ok");
  });
  assert.equal(await response.text(), "ok");
  assert.deepEqual(seen, [feed.href, tag.href, cdn]);
  for (const link of [
    "http://github.com/example/catch/releases/download/unsafe",
    "https://github.com/wrong/repo/releases/download/file",
    "https://example.invalid/unsigned",
    feed.href,
  ])
    await assert.rejects(
      download(feed, async () => Response.redirect(link, 302)),
      /redirect/,
    );
});

test("manifest validation binds the version, target, repository and previous version", () => {
  const target = "macos-aarch64";
  const repository = "example/catch";
  const url = updateUrl(repository, "1.0.0", target).href;
  const feed: Feed = {
    version: "1.0.0",
    notes: "Release",
    previousVersion: "0.9.0",
    windowsVersion: null,
    platforms: { "darwin-aarch64": { url, signature: "signed" } },
    candidate: {
      repository,
      runId: "1",
      attempt: 1,
      sha: "a".repeat(40),
      manifestSha256: { [target]: "b".repeat(64) },
    },
  };
  assert.equal(validateFeed(feed, repository, target).url, url);
  for (const change of [
    { version: "1.0.1" },
    { windowsVersion: "1.1.0" },
    { previousVersion: "1.0.0" },
    { notes: " " },
    { platforms: {} },
  ])
    assert.throws(() => validateFeed({ ...feed, ...change }, repository, target));
  assert.throws(() => validateFeed(feed, "another/catch", target));
  assert.throws(() => validateFeed(feed, repository, "macos-x86_64"));
  assert.throws(() => serialize({ ...feed, notes: "中".repeat(feedByteLimit) }), /too large/);
  assert.ok(older("1.9.99", "1.10.0"));
  assert.ok(!older("1.1.1", "1.1.1"));
  assert.throws(() => older("1.0.0-beta", "1.1.0"));
});

test("feed reads apply a byte limit even without a declared size", async () => {
  const limit = "a".repeat(feedByteLimit);
  assert.equal(await boundedText(new Response(limit)), limit);
  await assert.rejects(boundedText(new Response(limit + "a")), /too large/);
});
