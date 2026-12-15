import assert from "node:assert/strict";
import { test } from "node:test";
import { feedName, installerName, updateName, updateUrl } from "./feed-address.ts";
import { Repository } from "./github-fixture.ts";
import { github } from "./github-publication.ts";
import { packages, targets } from "./targets.ts";
import { dispatch, expected } from "./test-fixture.ts";

test("a draft binds every original installer, update, signature and feed to the tested tag", async () => {
  const repo = new Repository();
  await repo.ship("1.2.3", null);
  assert.equal(repo.uploads.length, 11);
  assert.equal(repo.latest?.target_commitish, expected.sha);
  assert.equal(repo.latest?.body, dispatch.CATCH_RELEASE_NOTES);
  for (const target of targets) {
    const read = (name: string) => repo.files.get(`v1.2.3/${name}`)!.toString();
    const { platform } = packages[target];
    const feed = JSON.parse(read(feedName(target)));
    assert.equal(feed.version, "1.2.3");
    assert.equal(feed.notes, dispatch.CATCH_RELEASE_NOTES);
    assert.equal(feed.candidate.sha, expected.sha);
    assert.equal(feed.candidate.attempt, expected.attempt);
    assert.deepEqual(Object.keys(feed.platforms), [platform]);
    assert.equal(feed.platforms[platform].url, updateUrl(repo.repo, "1.2.3", target).href);
    const name = updateName("1.2.3", target);
    assert.equal(feed.platforms[platform].signature, read(name + ".sig"));
    assert.equal(read(name), `${target} 1.2.3 original update`);
    assert.ok(read(installerName("1.2.3", target)).startsWith(target));
  }
  assert.deepEqual(repo.changes, ["v1.2.3"]);
});

test("an interrupted draft retries missing bytes only and refuses tampering or an incomplete public release", async () => {
  const repo = new Repository();
  repo.failUpload = updateName("1.2.3", "macos-aarch64");
  await assert.rejects(repo.ship("1.2.3", null), /upload/);
  assert.equal(repo.latest, undefined);
  assert.equal(repo.uploads.length, 1);
  const draft = repo.releases[0];
  assert.ok(draft.draft);
  const asset = draft.assets[0];
  const digest = asset.digest;
  asset.digest = "changed";
  await assert.rejects(repo.ship("1.2.3", null), /mismatched/);
  asset.digest = digest;
  draft.target_commitish = "b".repeat(40);
  await assert.rejects(repo.ship("1.2.3", null), /tested candidate/);
  draft.target_commitish = expected.sha;
  repo.failUpload = "";
  await repo.ship("1.2.3", null);
  await repo.ship("1.2.3", null);
  assert.equal(repo.uploads.length, 11);
  assert.deepEqual(repo.changes, ["v1.2.3"]);
  draft.assets = draft.assets.filter((item) => item !== asset);
  await assert.rejects(repo.ship("1.2.3", null), /incomplete/);
  assert.equal(repo.uploads.length, 11);
});

test("macOS-only release carries the last Windows feed without attaching its installer", async () => {
  const repo = new Repository();
  await repo.ship("1.0.0", null);
  await repo.ship("1.1.0", "1.0.0", false);
  const win = feedName("windows-x86_64");
  assert.deepEqual(repo.files.get(`v1.1.0/${win}`), repo.files.get(`v1.0.0/${win}`));
  assert.ok(repo.latest?.assets.every((asset) => !asset.name.endsWith(".exe")));
  await assert.rejects(repo.ship("1.2.0", "1.1.0"), /changed after/);
  await repo.ship("1.2.0", "1.1.0", "1.0.0");
  assert.deepEqual(repo.changes, ["v1.0.0", "v1.1.0", "v1.2.0"]);
});

test("first Windows publication requires evidence of a missing Windows feed", async () => {
  const repo = new Repository();
  await repo.ship("1.0.0", null, false);
  assert.ok(!repo.files.has("v1.0.0/latest-windows-x86_64.json"));
  await assert.rejects(repo.ship("1.1.0", "1.0.0"), /disappeared/);
  await repo.ship("1.1.0", "1.0.0", null);
  assert.equal(repo.latest?.tag_name, "v1.1.0");
});

test("a changed tag, prerelease, unexpected asset, or different notes never permits writing a release", async () => {
  const repo = new Repository();
  repo.tags.set("v1.2.3", "b".repeat(40));
  await assert.rejects(repo.ship("1.2.3", null), /different commit/);
  repo.tags.delete("v1.2.3");
  repo.tags.set("v1.2.3-other", "b".repeat(40));
  await repo.ship("1.2.3", null);
  const original = repo.latest!;
  original.prerelease = true;
  await assert.rejects(repo.ship("1.2.3", null));
  original.prerelease = false;
  original.body = "mismatched";
  await assert.rejects(repo.ship("1.2.3", null), /tested candidate/);
  original.body = dispatch.CATCH_RELEASE_NOTES;
  original.assets.push({ ...original.assets[0], name: "unknown.exe" });
  await assert.rejects(repo.ship("1.2.3", null), /Unexpected/);
  assert.equal(repo.changes.length, 1);
});

test("tag lookup fails closed on API and pagination errors and accepts peeled commit metadata", async () => {
  for (const status of [403, 404, 429, 500]) {
    const client = github("example/catch", "fixture", async () => new Response(null, { status }));
    await assert.rejects(client.checkTag("v1.0.0", expected.sha, false), /HTTP/);
  }
  for (const refs of [{}, [{ ref: "refs/tags/v1.0.0" }]]) {
    const client = github("example/catch", "fixture", async () =>
      Response.json(refs, { headers: { link: "next" } }),
    );
    await assert.rejects(client.checkTag("v1.0.0", expected.sha, false), /paginated/);
  }
  const client = github("example/catch", "fixture", async (input) =>
    String(input).includes("commits/")
      ? Response.json({ sha: expected.sha }, { headers: { link: "next" } })
      : Response.json([{ ref: "refs/tags/v1.0.0" }]),
  );
  await client.checkTag("v1.0.0", expected.sha, true);
});

test("only HTTP 404 means no Latest, and a competing publication prevents activation", async () => {
  const bad = github("example/catch", "fixture", async () => Response.json(null));
  await assert.rejects(bad.latest(), /metadata/);
  const repo = new Repository();
  await repo.ship("1.0.0", null);
  let reads = 0;
  await assert.rejects(
    repo.ship("1.1.0", "1.0.0", false, async (input, init) => {
      if (String(input).endsWith("/releases/latest") && ++reads === 2)
        return Response.json({ ...repo.latest, id: 99 });
      return repo.request(input, init);
    }),
    /Latest changed/,
  );
  assert.deepEqual(repo.changes, ["v1.0.0"]);
});

test("anonymous verification is retried without publishing twice", async () => {
  const repo = new Repository();
  repo.missing = "v1.2.3/Catch-v1.2.3-macOS-aarch64.dmg";
  await assert.rejects(repo.ship("1.2.3", null), /Anonymous/);
  repo.missing = "";
  await repo.ship("1.2.3", null);
  assert.equal(repo.changes.length, 1);
});
