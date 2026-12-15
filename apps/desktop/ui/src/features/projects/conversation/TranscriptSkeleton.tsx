import "./TranscriptSkeleton.css";
import { useId } from "react";

import { usePulseDelay } from "../../../shared/skeletonPulse";
import { useSkeletonDelay } from "../../../shared/skeletonDelay";

/** Placeholder turns: who speaks and each text line's width. */
const TURNS: { kind: "user" | "agent" | "tool"; lines: number[] }[] = [
  { kind: "user", lines: [62] },
  { kind: "agent", lines: [96, 88, 54] },
  { kind: "tool", lines: [40] },
  { kind: "user", lines: [74, 38] },
  { kind: "agent", lines: [92, 80, 86, 46] },
];

/**
 * A conversation's shape while its history is read: the timeline, a dot for each speaker and lines
 * of text, so a long read shows progress instead of an empty pane and the transcript takes its place.
 */
export function TranscriptSkeleton({ label }: { label: string }) {
  const labelId = useId();
  const pulse = usePulseDelay<HTMLDivElement>();
  const shown = useSkeletonDelay();
  return (
    <div
      ref={pulse}
      className="transcript-skeleton"
      role="status"
      aria-labelledby={labelId}
      style={{ visibility: shown ? undefined : "hidden" }}
    >
      <p id={labelId} className="visually-hidden">
        {label}
      </p>
      <div className="transcript-line">
        {TURNS.map(({ kind, lines }, index) => (
          <div key={index} className="skeleton-turn" data-kind={kind}>
            {kind !== "tool" && <span className="message-dot skeleton-dot skeleton-pulse" />}
            {kind !== "tool" && <span className="skeleton-bar skeleton-pulse skeleton-name" />}
            {lines.map((width, line) => (
              <span key={line} className="skeleton-bar skeleton-pulse" style={{ width: `${width}%` }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
