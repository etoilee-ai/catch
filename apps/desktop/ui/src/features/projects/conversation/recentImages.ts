import type { QueryClient } from "@tanstack/react-query";

/**
 * Images recently shown from history, so returning to a conversation does not read them again.
 * Bounded by size because one source image can be megabytes. A key names one exact source record
 * by position and checksum, and the history read that issued it rechecked the source, so a
 * changed, moved or unreadable record never hits: its history gets new entry IDs.
 */
export class RecentImages {
  #images = new Map<string, string>();
  #size = 0;
  #handOver = Promise.resolve();

  constructor(
    readonly budget = 48 * 1024 * 1024,
    readonly afterPaint: (signal?: AbortSignal) => Promise<void> = afterNextPaint,
  ) {}

  /** A `null` key reads without remembering. Only a loaded `src` is remembered, never a problem. */
  async read<T extends object>(
    key: string | null,
    load: () => Promise<T>,
    getSignal?: () => AbortSignal,
  ): Promise<T | { src: string }> {
    const src = key === null ? undefined : this.get(key);
    if (src !== undefined) {
      // Reading React Query's signal opts into cancellation; an uncached IPC read cannot cancel.
      await this.#turn(getSignal?.());
      return { src };
    }
    const value = await load();
    if (key !== null && "src" in value && typeof value.src === "string") this.set(key, value.src);
    return value;
  }

  get(key: string): string | undefined {
    const src = this.#images.get(key);
    if (src !== undefined) {
      this.#images.delete(key);
      this.#images.set(key, src);
    }
    return src;
  }

  set(key: string, src: string) {
    this.#forget(key);
    if (src.length > this.budget) return;
    this.#images.set(key, src);
    this.#size += src.length;
    for (const oldest of this.#images.keys()) {
      if (this.#size <= this.budget) break;
      this.#forget(oldest);
    }
  }

  /**
   * The page parses a data URL on its main thread, tens of milliseconds for a large image. A hit is
   * ready at once, so every remembered image would land in the frame that first shows the text.
   * Hand them over one at a time, each after the page has painted.
   */
  #turn(signal?: AbortSignal) {
    const turn = this.#handOver.then(() => {
      if (!signal?.aborted) return this.afterPaint(signal);
    });
    this.#handOver = turn;
    return turn;
  }

  #forget(key: string) {
    const src = this.#images.get(key);
    if (src === undefined) return;
    this.#images.delete(key);
    this.#size -= src.length;
  }
}

function afterNextPaint(signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    let frame: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    if (signal?.aborted) return finish();
    signal?.addEventListener("abort", finish, { once: true });
    if (typeof requestAnimationFrame === "undefined") {
      timer = setTimeout(finish);
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        timer = setTimeout(finish);
      });
    });
  });
}

// One per query cache, so the images live and go with the rest of the window's cached reads.
const byClient = new WeakMap<QueryClient, RecentImages>();

export function recentImages(client: QueryClient): RecentImages {
  let images = byClient.get(client);
  if (images === undefined) {
    images = new RecentImages();
    byClient.set(client, images);
  }
  return images;
}
