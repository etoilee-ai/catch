import type { ArtifactKind } from "../api";
import { projectColor } from "./projectColors";
import "./marks.css";

/**
 * A project's colour square. `color` is the stored colour name; a project without one, and
 * unclassified conversations, draw the neutral square. Lists draw it at the default size; `small`
 * sits in a dense row and `large` stands on its own, as in the first run's cards.
 */
export function ProjectSquare({
  color,
  small = false,
  large = false,
}: {
  color: string | null;
  small?: boolean;
  large?: boolean;
}) {
  return (
    <span
      className="project-square"
      data-project-color={projectColor(color) ?? "none"}
      data-size={small ? "small" : large ? "large" : undefined}
      aria-hidden="true"
    />
  );
}

/** The hollow square that stands for every project at once. */
export function AllProjectsSquare() {
  return <span className="project-square" data-all aria-hidden="true" />;
}

/** An Agent's colour, as its dots and its bars on the timeline show it; `small` beside a count. */
export function AgentDot({ agent, small = false }: { agent: string; small?: boolean }) {
  return (
    <span
      className="agent-dot"
      data-agent={agent}
      data-size={small ? "small" : undefined}
      aria-hidden="true"
    />
  );
}

/** A file's type as a badge in its kind's colour: its extension, such as MD or CSV. */
export function FileBadge({
  kind,
  label,
  small = false,
}: {
  kind: ArtifactKind;
  label: string;
  small?: boolean;
}) {
  return (
    <span className="file-badge" data-kind={kind} data-size={small ? "small" : undefined} aria-hidden="true">
      {label}
    </span>
  );
}
