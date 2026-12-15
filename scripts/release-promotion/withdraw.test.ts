import assert from "node:assert/strict";
import { test } from "node:test";
import { Repository } from "./github-fixture.ts";
import { withdraw } from "./github-release.ts";
import { feedName, installerName, updateName } from "./feed-address.ts";

test("withdrawal restores the tested platform set, skips withdrawn builds forever and is idempotent", async () => {
  const repo = new Repository();
  await repo.ship("1.0.0", null);
  await repo.ship("1.1.0", "1.0.0", false);
  await repo.ship("1.2.0", "1.1.0", "1.0.0");
  await repo.rollback("1.1.5");
  await repo.rollback("1.1.5");
  assert.equal(repo.latest?.tag_name, "v1.1.0");
  assert.equal(repo.changes.length, 4);
  await assert.rejects(repo.ship("1.2.0", "1.1.0", "1.0.0"), /reactivate/);
  await assert.rejects(repo.ship("1.1.9", "1.1.0", "1.0.0"), /including withdrawals/);
  await repo.ship("1.3.0", "1.1.0", "1.0.0");
  await repo.rollback("1.2.0");
  assert.equal(repo.latest?.tag_name, "v1.1.0");
  await repo.rollback("1.0.0");
  assert.equal(repo.latest?.tag_name, "v1.0.0");
});

test("missing Windows history, bad cutoff or missing release never moves Latest", async () => {
  const repo = new Repository();
  await assert.rejects(repo.rollback("1.0.0"), /No stable/);
  await repo.ship("1.0.0", null, false);
  await repo.ship("1.1.0", "1.0.0", null);
  await assert.rejects(repo.rollback("invalid"), /release version/);
  await assert.rejects(repo.rollback("0.9.1"), /No earlier/);
  await assert.rejects(repo.rollback("1.0.0"), /No earlier windows/);
  await assert.rejects(withdraw({ ...repo.env, GITHUB_REF: "refs/heads/dev" }, repo.request), /stable main/);
  assert.equal(repo.latest?.tag_name, "v1.1.0");
});

test("all earlier feeds, signatures and signed bytes are checked before moving Latest", async () => {
  const repo = new Repository();
  await repo.ship("1.0.0", null);
  await repo.ship("1.1.0", "1.0.0");
  repo.missing = `v1.0.0/${installerName("1.0.0", "macos-aarch64")}`;
  await assert.rejects(repo.rollback("1.0.0"), /dmg/);
  assert.equal(repo.latest?.tag_name, "v1.1.0");
  const update = updateName("1.0.0", "windows-x86_64");
  for (const name of [feedName("macos-x86_64"), update + ".sig", update]) {
    const path = `v1.0.0/${name}`;
    repo.missing = path;
    await assert.rejects(repo.rollback("1.0.0"));
    repo.missing = "";
    const original = repo.files.get(path)!;
    repo.files.set(path, Buffer.from("tampered"));
    await assert.rejects(repo.rollback("1.0.0"), /digest mismatch|signature|does not match/);
    repo.files.set(path, original);
  }
  assert.equal(repo.latest?.tag_name, "v1.1.0");
  assert.equal(repo.changes.length, 2);
});
