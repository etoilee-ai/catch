import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadPrevious } from "../release-smoke/previous.ts";
import { verifiedRelease, fingerprint, publicationDecision, type ReadyCandidate } from "./candidate.ts";
import { feedName, installerName, updateName } from "./feed-address.ts";
import { checkDownloads, checkUpdate, readFeeds, served, windows, type Feeds } from "./feed-set.ts";
import { manifest, older, serialize } from "./feed.ts";
import { github, missingAssets, stableVersion, type Release, type Upload } from "./github-publication.ts";
import { validateVersion, versionOfTag } from "./release-plan.ts";
import { packages } from "./targets.ts";

async function stage(folder: string, temp: string, source: ReadyCandidate, active: Feeds) {
  const files: Upload[] = [];
  const add = async (name: string, file: string) => {
    files.push({ name, file, ...(await fingerprint(file)) });
  };
  const win = source.selectedTargets.includes(windows) ? source.version : (active[windows]?.version ?? null);
  const next: Feeds = {};
  if (active[windows]) next[windows] = active[windows];
  for (const target of source.selectedTargets) {
    const { installer, update } = packages[target];
    const dir = join(folder, target);
    await add(installerName(source.version, target), join(dir, installer));
    const name = updateName(source.version, target);
    if (installer !== update) await add(name, join(dir, update));
    const sig = join(dir, `${update}.sig`);
    await add(`${name}.sig`, sig);
    next[target] = manifest(source, target, readFileSync(sig, "utf8"), win);
  }
  for (const target of served(next)) {
    const name = feedName(target);
    const path = join(temp, name);
    writeFileSync(path, serialize(next[target]!));
    await add(name, path);
  }
  return files;
}

function checkIdentity(release: Release, source: ReadyCandidate, draft: boolean) {
  if (
    release.draft !== draft ||
    release.prerelease ||
    release.tag_name !== `v${source.version}` ||
    (draft && release.target_commitish !== source.sha) ||
    release.body?.trimEnd() !== source.notes.trimEnd()
  )
    throw new Error("GitHub release does not match the tested candidate");
}

export async function publish(folder: string, env: NodeJS.ProcessEnv, request = fetch) {
  const source = await verifiedRelease(folder, env);
  const client = github(source.repository, env.GH_TOKEN ?? "", request);
  const tag = `v${source.version}`;
  const current = await client.latest();
  const releases = await client.releases();
  const matching = releases.filter((release) => release.tag_name === tag);
  if (matching.length > 1) throw new Error("Ambiguous release tag");
  const existing = matching.at(0);
  const retry = existing !== undefined && !existing.draft;
  if (retry && current?.id !== existing.id)
    throw new Error("Cannot reactivate a withdrawn or superseded release");
  for (const release of releases) {
    const version = versionOfTag(release.tag_name);
    if (!version || release.draft || release.prerelease) continue;
    if (!current || (!retry && !older(version, source.version)))
      throw new Error("Release version must exceed every published version, including withdrawals");
  }
  if (current && !retry && !older(stableVersion(current), source.version))
    throw new Error("The release version must advance GitHub Latest");
  await client.checkTag(tag, source.sha, retry);
  const active: Feeds = current ? await readFeeds(client, current) : {};
  for (const target of source.selectedTargets) {
    const decision = publicationDecision(active[target] ?? null, source, target);
    if ((decision === "already-published") !== retry) throw new Error("Stable feed changed after testing");
  }
  if (!source.selectedTargets.includes(windows) && active[windows])
    await checkUpdate(client, active[windows], windows);
  const scratch = mkdtempSync(join(tmpdir(), "catch-publish-"));
  try {
    const files = await stage(folder, scratch, source, active);
    const release = existing ?? (await client.create(source.version, source.sha, source.notes));
    checkIdentity(release, source, !retry);
    for (const asset of missingAssets(release, files)) await client.upload(release, asset);
    const staged = await client.byId(release.id);
    checkIdentity(staged, source, !retry);
    if (staged.id !== release.id || missingAssets(staged, files).length)
      throw new Error("Incomplete GitHub release draft");
    await client.checkTag(tag, source.sha, retry);
    const published = retry ? staged : await client.activate(staged, current);
    checkIdentity(published, source, false);
    await client.checkTag(tag, source.sha, true);
    missingAssets(published, files);
    await checkDownloads(client, published);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function withdraw(env: NodeJS.ProcessEnv, request = fetch) {
  if (
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.CATCH_RELEASE_CHANNEL !== "stable" ||
    !env.CATCH_UPDATER_PUBLIC_KEY
  )
    throw new Error("Withdrawal requires the stable main workflow and updater public key");
  const cutoff = env.CATCH_WITHDRAW_TO ?? "";
  validateVersion(cutoff);
  const client = github(env.GITHUB_REPOSITORY ?? "", env.GH_TOKEN ?? "", request);
  const current = await client.latest();
  if (!current) throw new Error("No stable release to withdraw");
  let restore = current;
  let feeds = await readFeeds(client, restore);
  const required = served(feeds);
  // Each new release points at the version that was actually active and tested.
  while (older(cutoff, stableVersion(restore))) {
    const previous = feeds["macos-aarch64"]!.previousVersion;
    if (!previous) throw new Error("No earlier stable version meets the cutoff");
    restore = await client.byTag(previous);
    if (stableVersion(restore) !== previous) throw new Error("Unexpected predecessor release");
    feeds = await readFeeds(client, restore);
  }
  if (restore.id === current.id) {
    await checkDownloads(client, current);
    return;
  }
  await client.checkTag(restore.tag_name, feeds["macos-aarch64"]!.candidate.sha, true);
  const scratch = mkdtempSync(join(tmpdir(), "catch-restore-"));
  try {
    for (const target of required) {
      const feed = feeds[target];
      if (!feed) throw new Error(`No earlier ${target} version can be restored`);
      await checkUpdate(client, feed, target);
      const { url, signature } = feed.platforms[packages[target].platform];
      await downloadPrevious(
        { version: feed.version, url: new URL(url), signature },
        scratch,
        env.CATCH_UPDATER_PUBLIC_KEY,
        request,
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const restored = await client.activate(restore, current);
  await checkDownloads(client, restored);
}
