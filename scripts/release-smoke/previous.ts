import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { boundedText } from "../release-promotion/feed.ts";
import { verifyUpdateSignature } from "../release-promotion/minisign.ts";
import { download, updateUrl } from "../release-promotion/feed-address.ts";
import { packages, type Target } from "../release-promotion/targets.ts";

const maximumUpdate = 512 * 1024 * 1024;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
export function version(value: unknown): string {
  if (typeof value !== "string" || value.trim() !== value || !versionPattern.test(value))
    throw new Error("Expected an exact release version");
  return value;
}

function newer(candidate: string, previous: string) {
  const before = version(previous).split(".").map(BigInt);
  for (const [index, part] of version(candidate).split(".").map(BigInt).entries())
    if (part !== before[index]) return part > before[index];
  return false;
}

export { stableFeed } from "../release-promotion/feed-address.ts";

export type Previous = { version: string; url: URL; signature: string };
export type Predecessor = Previous;

export function previousManifest(
  manifest: unknown,
  feed: URL,
  target: Target,
  candidate: string,
): Predecessor {
  const value = manifest as {
    version?: unknown;
    platforms?: Record<string, { url?: unknown; signature?: unknown }>;
  } | null;
  const previous = version(value?.version);
  if (!newer(candidate, previous))
    throw new Error("The candidate must be newer than the previous stable release");
  const { platform: key } = packages[target];
  const platform = value?.platforms?.[key];
  if (
    typeof platform?.url !== "string" ||
    typeof platform.signature !== "string" ||
    !platform.signature.trim()
  )
    throw new Error("The stable feed is missing the architecture's signed update");
  const repository = feed.pathname.split("/").slice(1, 3).join("/");
  const url = updateUrl(repository, previous, target);
  if (platform.url !== url.href)
    throw new Error("Expected the exact signed GitHub asset for this repository, version and platform");
  return { version: previous, url, signature: platform.signature };
}

/** Only a missing platform feed may skip upgrade testing, with explicit bootstrap permission. */
export async function readPrevious(
  feed: URL,
  target: Target,
  candidate: string,
  { bootstrap = false, firstWindows = false } = {},
  request = fetch,
): Promise<Predecessor | null> {
  const response = await download(feed, request);
  if (response.status === 404 && (bootstrap || (target === "windows-x86_64" && firstWindows))) return null;
  if (!response.ok)
    throw new Error(`Previous stable feed HTTP ${response.status}; only explicit bootstrap permits 404`);
  const body = await boundedText(response);
  const previous = previousManifest(JSON.parse(body), feed, target, candidate);
  return previous;
}

/** Authenticate the original update bytes before any of them are extracted or run. */
export async function downloadPrevious(
  previous: Previous,
  scratch: string,
  publicKey: string,
  request = fetch,
) {
  const response = await download(previous.url, request, "GET", 120_000);
  if (!response.ok || !response.body) throw new Error(`Previous stable update HTTP ${response.status}`);
  let bytes = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      done(bytes > maximumUpdate ? new Error("Previous stable update is too large") : null, chunk);
    },
  });
  const name = previous.url.pathname.split("/").at(-1)!;
  const file = join(scratch, `previous-${name}`);
  await pipeline(
    Readable.from(response.body as AsyncIterable<Uint8Array>),
    limit,
    createWriteStream(file, { flags: "wx" }),
  );
  await verifyUpdateSignature(file, previous.signature, publicKey);
  return file;
}
