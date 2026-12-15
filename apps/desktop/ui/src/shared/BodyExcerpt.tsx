import type { ArtifactHit } from "../api";
import "./BodyExcerpt.css";
import { Highlighted } from "./Highlighted";

// Clip context on either side of the first hit, including when opening a preview narrows the list.
export function BodyExcerpt({ body }: { body: NonNullable<ArtifactHit["body"]> }) {
  const [first, ...rest] = body.highlights;
  if (!first) return <span className="search-body-plain">{body.snippet}</span>;
  const [start, end] = first;
  const chars = Array.from(body.snippet);
  return (
    <span className="search-body-excerpt">
      <span>
        <bdi>{chars.slice(0, start).join("")}</bdi>
      </span>
      <mark>{chars.slice(start, end).join("")}</mark>
      <span>
        <Highlighted text={chars.slice(end).join("")} ranges={rest.map(([a, b]) => [a - end, b - end])} />
      </span>
    </span>
  );
}
