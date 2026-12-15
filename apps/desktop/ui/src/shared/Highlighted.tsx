import "./Highlighted.css";

/**
 * `text` with the ranges a search matched marked; ranges count characters (code points), as the
 * shell does, not UTF-16 units.
 */
export function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const chars = Array.from(text);
  const parts: { text: string; matched: boolean }[] = [];
  let at = 0;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(start, at);
    if (end <= from) continue;
    if (from > at) parts.push({ text: chars.slice(at, from).join(""), matched: false });
    parts.push({ text: chars.slice(from, end).join(""), matched: true });
    at = end;
  }
  if (at < chars.length) parts.push({ text: chars.slice(at).join(""), matched: false });
  return (
    <>
      {parts.map((part, index) =>
        part.matched ? (
          <mark key={index} className="search-match">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
