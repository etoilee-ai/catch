import { excerptText, type MarkdownLocation } from "../shared/markdownLocation";
import { libraryMatches } from "./library-matches";
import type { SearchResults } from "../api";

export type BodyMatch = SearchResults["artifacts"][number]["body"];

// The index counts Unicode scalars, flattens whitespace and marks clipped ends with an ellipsis.
// Revalidate the surrounding excerpt too. A common word alone cannot identify a stale result.
export function previewLocation(text: string, body?: BodyMatch) {
  const first = body?.highlights[0];
  if (!body || !first) return;
  const [start, end] = first;
  const chars = Array.from(body.snippet);
  if (start < 0 || end <= start || end > chars.length) return;
  const from = start > 0 && chars[0] === "…" ? 1 : 0;
  const to = end < chars.length && chars.at(-1) === "…" ? chars.length - 1 : chars.length;
  const excerpt = chars.slice(from, to).join("");
  const offset = excerptText(text).indexOf(excerpt);
  if (offset < 0) return;
  const index = offset + chars.slice(from, start).join("").length;
  const term = chars.slice(start, end).join("");
  return { index, term };
}

export function previewHit(view: HTMLElement, target?: MarkdownLocation) {
  if (!target) return;
  const block = view.querySelector<HTMLElement>("[data-excerpt-offset]");
  if (!block || block.closest("[hidden]")) return;
  const offset = Number(block.dataset.excerptOffset);
  return libraryMatches(block, target.term, "[data-excerpt-offset]", offset)[0];
}
