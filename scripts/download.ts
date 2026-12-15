import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

// pnpm dev waits for this before opening the window, so a stalled connection must give up soon,
// while a slow one that keeps sending finishes.
export async function download(
  url: string,
  destination: string,
  { stallMs = 30_000, totalMs = 300_000, headers = {} as Record<string, string> } = {},
) {
  const stalled = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const progress = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(new Error(`${url}: no data for ${stallMs / 1000} s`)), stallMs);
  };
  progress();
  try {
    const signal = AbortSignal.any([stalled.signal, AbortSignal.timeout(totalMs)]);
    const response = await fetch(url, { signal, headers });
    if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`);
    // The DOM and Node declarations of the same web stream differ only in types.
    const body = Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>);
    body.on("data", progress);
    await pipeline(body, createWriteStream(destination));
  } finally {
    clearTimeout(timer);
  }
}
