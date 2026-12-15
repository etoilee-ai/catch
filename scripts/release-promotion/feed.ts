import { isDeepStrictEqual } from "node:util";
import { publicationMarker, type ReadyCandidate } from "./candidate.ts";
import { updateUrl } from "./feed-address.ts";
import { packages, type Target } from "./targets.ts";

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
export const feedByteLimit = 64 * 1024;

export function older(version: string, than: string): boolean {
  if (!semver.test(version) || !semver.test(than)) throw new Error("Invalid release version");
  const newer = than.split(".").map(BigInt);
  for (const [index, part] of version.split(".").map(BigInt).entries())
    if (part !== newer[index]) return part < newer[index];
  return false;
}

export interface Feed {
  version: string;
  notes: string;
  platforms: Record<string, { url: string; signature: string }>;
  candidate: ReturnType<typeof publicationMarker>;
  previousVersion: string | null;
  windowsVersion: string | null;
}

export function manifest(
  source: ReadyCandidate,
  target: Target,
  signature: string,
  windowsVersion: string | null,
): Feed {
  const { version, notes, repository } = source;
  const feed = {
    version,
    notes,
    candidate: publicationMarker(source),
    previousVersion: source.predecessors[target] ?? null,
    windowsVersion,
    platforms: {
      [packages[target].platform]: {
        url: updateUrl(repository, version, target).href,
        signature: signature.trim(),
      },
    },
  };
  validateFeed(feed, repository, target);
  return feed;
}

export function validateFeed(feed: Feed, repository: string, target: Target) {
  const { version, notes, previousVersion, windowsVersion, candidate } = feed;
  const { platform } = packages[target];
  if (
    typeof version !== "string" ||
    !semver.test(version) ||
    typeof notes !== "string" ||
    !notes.trim() ||
    (previousVersion !== null && (typeof previousVersion !== "string" || !older(previousVersion, version))) ||
    (windowsVersion !== null && (typeof windowsVersion !== "string" || older(version, windowsVersion))) ||
    (target === "windows-x86_64" && windowsVersion !== version) ||
    candidate?.repository !== repository ||
    !/^[a-f0-9]{40}$/u.test(candidate.sha) ||
    !/^[a-f0-9]{64}$/u.test(candidate.manifestSha256?.[target] ?? "")
  )
    throw new Error(`Invalid release evidence in ${platform} feed`);
  const item = feed.platforms?.[platform];
  if (
    !item ||
    !isDeepStrictEqual(Object.keys(feed.platforms), [platform]) ||
    item.url !== updateUrl(repository, version, target).href ||
    typeof item.signature !== "string" ||
    !item.signature.trim()
  )
    throw new Error(`Missing or mismatched signed ${platform} update`);
  return item;
}

export function serialize(feed: Feed): string {
  const text = JSON.stringify(feed, null, 2) + "\n";
  if (Buffer.byteLength(text) > feedByteLimit) throw new Error("Stable feed is too large");
  return text;
}

export async function boundedText(response: Response) {
  if (!response.body) throw new Error("Stable feed is empty");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString("utf8");
      bytes += value.length;
      if (bytes > feedByteLimit) throw new Error("Stable feed is too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
}
