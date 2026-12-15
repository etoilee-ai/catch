import type { ArtifactChange } from "../api";

// Keep a verbatim phrase around the first changed word. Only strip Markdown
// list/heading syntax from a collapsed preview, never from the recorded diff.
export function changeExcerpt(change: ArtifactChange) {
  const lines = change.hunks.flat();
  const first = (sign: string) => {
    const raw =
      lines
        .find((line) => line.startsWith(sign) && line.slice(1).trim())
        ?.slice(1)
        .trim() ?? "";
    return /\.(md|markdown)$/i.test(change.path) ? raw.replace(/^(?:#{1,6}|[-*+])\s+/u, "") : raw;
  };
  const added = first("+");
  const removed = first("-");
  const text = Array.from(added || removed);
  if (text.length <= 100) return text.join("");
  const before = Array.from(removed);
  let offset = 0;
  if (added && removed) {
    // A removal can leave an unchanged prefix ending in punctuation.
    while (offset < text.length - 1 && text[offset] === before[offset]) offset++;
  }
  // Prefer sentence boundaries. Fall back to a short window for long prose or code.
  const stop = (i: number) =>
    /[。！？]/u.test(text[i]!) || (/[.!?]/u.test(text[i]!) && (!text[i + 1] || /\s/u.test(text[i + 1]!)));
  let start = offset;
  while (start > 0 && !stop(start - 1)) start--;
  // A long list of checks may share a prefix. Start at the changed clause
  // when the whole sentence would run past the preview.
  if (text.length - start > 100) {
    for (let i = offset - 1; i >= start; i--) {
      if (/[，；]/u.test(text[i]!) || (/[,;]/u.test(text[i]!) && /\s/u.test(text[i + 1]!))) {
        start = i + 1;
        break;
      }
    }
  }
  if (offset - start > 60) start = offset - 24;
  while (start < offset && /\s/u.test(text[start]!)) start++;
  let end = Math.min(offset + 1, text.length);
  while (end < text.length && end - start < 100 && !stop(end - 1)) end++;
  const prefix = start > 0 && !stop(start - 1) && !/[\s，；]/u.test(text[start - 1]!);
  return (
    (prefix ? "…" : "") +
    text.slice(start, end).join("").trim() +
    (end < text.length && !stop(end - 1) ? "…" : "")
  );
}
