import { useLayoutEffect, useRef, type RefObject } from "react";
import type { TranscriptRow } from "./transcriptRows";

type Snapshot = {
  child: Element;
  row: Element;
  entries: TranscriptRow["entries"];
  offset: number;
  width: number;
  height: number;
  route: string;
  interaction: number;
};

/** Only an internal offset is restored; outer row movement remains the virtualizer's authority. */
export function useWorkReadingAnchor(
  scroll: RefObject<HTMLDivElement | null>,
  rows: TranscriptRow[],
  route: string,
  interaction: RefObject<number>,
  compensate: (delta: number) => void,
) {
  const saved = useRef<Snapshot | null>(null);
  const previousRoute = useRef(route);
  const current = useRef({ rows, route, compensate });
  useLayoutEffect(() => {
    current.current = { rows, route, compensate };
  });
  const capture = () => {
    const pane = scroll.current;
    if (!pane) return;
    const bounds = pane.getBoundingClientRect();
    const candidates = [...pane.querySelectorAll(".tool-run-entries > :not(.work-batch-heading)")];
    const visible = (child: Element) => {
      const box = child.getBoundingClientRect();
      return box.bottom > bounds.top && box.top < bounds.bottom;
    };
    const focused = candidates.find((child) => child.contains(document.activeElement) && visible(child));
    const child = focused ?? candidates.find(visible);
    const row = child?.closest<HTMLElement>(".transcript-row");
    const entry = row && current.current.rows[Number(row.dataset.index)];
    saved.current =
      child && row && entry?.toolRun
        ? {
            child,
            row,
            entries: entry.entries,
            offset: child.getBoundingClientRect().top - row.getBoundingClientRect().top,
            width: pane.clientWidth,
            height: pane.clientHeight,
            route: current.current.route,
            interaction: interaction.current,
          }
        : null;
  };
  const latestCapture = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    latestCapture.current = capture;
  });
  useLayoutEffect(() => {
    if (previousRoute.current !== route) {
      previousRoute.current = route;
      saved.current = null;
      return;
    }
    const pane = scroll.current;
    const before = saved.current;
    const row = before?.row as HTMLElement | undefined;
    const entry = row && rows[Number(row.dataset.index)];
    if (
      pane &&
      before &&
      entry?.toolRun &&
      before.child.isConnected &&
      before.row.contains(before.child) &&
      before.route === route &&
      before.interaction === interaction.current &&
      before.width === pane.clientWidth &&
      before.height === pane.clientHeight &&
      (entry.entries.length !== before.entries.length ||
        entry.entries.some((item, index) => item.id !== before.entries[index]?.id))
    ) {
      const offset = before.child.getBoundingClientRect().top - before.row.getBoundingClientRect().top;
      current.current.compensate(offset - before.offset);
    }
    capture();
  });
  useLayoutEffect(() => {
    const pane = scroll.current;
    const update = () => latestCapture.current?.();
    pane?.addEventListener("scroll", update, { passive: true });
    return () => pane?.removeEventListener("scroll", update);
  }, [scroll]);
}
