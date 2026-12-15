import { useLayoutEffect, useState, type RefObject } from "react";

import { useMessages } from "../../../lib/i18n";
import { messages } from "../messages";

export const TREE_WIDTH = { start: 470, min: 320, max: 760 };

/** The line between the list and the pane, dragged (or moved with the arrow keys) to resize the list. */
export function Splitter({
  list,
  width,
  onResize,
}: {
  list: RefObject<HTMLDivElement | null>;
  width: number;
  onResize: (width: number) => void;
}) {
  const t = useMessages(messages);
  const [drag, setDrag] = useState<{ x: number; width: number } | null>(null);
  const [renderedWidth, setRenderedWidth] = useState<number>();
  const listWidth = () => list.current?.clientWidth ?? width;
  const accessibleWidth = renderedWidth ?? width;
  useLayoutEffect(() => {
    const tree = list.current;
    if (!tree || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      if (tree.clientWidth > 0) setRenderedWidth(tree.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(tree);
    return () => observer.disconnect();
  }, [list]);
  const clamp = (next: number) => Math.max(TREE_WIDTH.min, Math.min(TREE_WIDTH.max, next));
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t.resize}
      title={t.resize}
      aria-valuenow={accessibleWidth}
      aria-valuemin={Math.min(TREE_WIDTH.min, accessibleWidth)}
      aria-valuemax={TREE_WIDTH.max}
      tabIndex={0}
      className="board-splitter"
      data-dragging={drag !== null || undefined}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ x: event.clientX, width: listWidth() });
      }}
      onPointerMove={(event) => drag !== null && onResize(clamp(drag.width + event.clientX - drag.x))}
      onLostPointerCapture={() => setDrag(null)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onResize(clamp(listWidth() - 16));
        if (event.key === "ArrowRight") onResize(clamp(listWidth() + 16));
      }}
    >
      <span />
    </div>
  );
}
