import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { assetUrl, download, feedName, installerName, stableFeed, updateName } from "./feed-address.ts";
import { boundedText, validateFeed, type Feed } from "./feed.ts";
import { stableVersion, type Github, type Release } from "./github-publication.ts";
import { macosTargets, packages, targets, type Target } from "./targets.ts";

export type Feeds = Partial<Record<Target, Feed>>;
export const windows = "windows-x86_64";

async function readFeed(client: Github, release: Release, target: Target, latest: boolean) {
  const version = stableVersion(release);
  const name = feedName(target);
  const url = latest ? stableFeed(client.repository, target) : assetUrl(client.repository, version, name);
  const response = await download(url, client.request);
  if (!response.ok) throw new Error(`Cannot read ${name} (HTTP ${response.status})`);
  const text = await boundedText(response);
  const digest = createHash("sha256").update(text).digest("hex");
  if (
    !release.assets.some(
      (asset) => asset.name === name && asset.state === "uploaded" && asset.digest === `sha256:${digest}`,
    )
  )
    throw new Error(`GitHub feed digest mismatch for ${name}`);
  const feed = JSON.parse(text) as Feed;
  validateFeed(feed, client.repository, target);
  return feed;
}

/** The Mac pair advances together. A Windows feed can point to an earlier full release. */
export async function readFeeds(client: Github, release: Release, latest = false) {
  const version = stableVersion(release);
  const [arm, intel] = await Promise.all(
    macosTargets.map((target) => readFeed(client, release, target, latest)),
  );
  if (
    arm.version !== version ||
    intel.version !== version ||
    arm.previousVersion !== intel.previousVersion ||
    arm.windowsVersion !== intel.windowsVersion ||
    !isDeepStrictEqual(arm.candidate, intel.candidate) ||
    arm.notes !== intel.notes
  )
    throw new Error("The two macOS feeds disagree with the stable release");
  const feeds: Feeds = { "macos-aarch64": arm, "macos-x86_64": intel };
  if (arm.windowsVersion !== null) {
    const win = await readFeed(client, release, windows, latest);
    if (
      win.version !== arm.windowsVersion ||
      (win.version === version && !isDeepStrictEqual(arm.candidate, win.candidate))
    )
      throw new Error("The Windows feed does not match this release");
    feeds[windows] = win;
  } else if (release.assets.some((asset) => asset.name === feedName(windows))) {
    throw new Error("Unexpected Windows feed");
  }
  return feeds;
}

export async function checkDownloads(client: Github, release: Release) {
  for (const asset of release.assets) {
    const response = await download(
      assetUrl(client.repository, stableVersion(release), asset.name),
      client.request,
      "HEAD",
    );
    if (!response.ok)
      throw new Error(`Anonymous download unavailable for ${asset.name} (HTTP ${response.status})`);
  }
  return readFeeds(client, release, true);
}

/** Check the referenced tag even when a Mac-only release carries an older Windows manifest. */
export async function checkUpdate(client: Github, feed: Feed, target: Target) {
  const { url, signature } = feed.platforms[packages[target].platform];
  const names = new Set([installerName(feed.version, target), updateName(feed.version, target)]);
  for (const name of names) {
    const file = await download(assetUrl(client.repository, feed.version, name), client.request, "HEAD");
    if (!file.ok) throw new Error(`Cannot download ${name}`);
  }
  const sig = await download(new URL(`${url}.sig`), client.request);
  if (!sig.ok || (await boundedText(sig)).trim() !== signature)
    throw new Error(`Missing or mismatched ${target} signature`);
}

export function served(feeds: Feeds) {
  return targets.filter((target) => feeds[target] !== undefined);
}
