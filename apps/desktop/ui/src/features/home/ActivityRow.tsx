import {
  createContext,
  useEffect,
  useContext,
  useId,
  useState,
  type ComponentProps,
  type Dispatch,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";

import { useMessages } from "../../lib/i18n";
import { messages } from "./messages";
import type { Range } from "./spans";

type Column = { hovered: number | null; setHovered: (column: number | null) => void };
const ActivityColumn = createContext<(Column & { announcement: HTMLSpanElement | null }) | null>(null);
const ActivityPointer = createContext<{
  row: string | null;
  setRow: Dispatch<SetStateAction<string | null>>;
} | null>(null);

/** Pointer activity temporarily owns the table's one card, while each row keeps its keyboard day. */
export function ActivityRows(props: ComponentProps<"ul">) {
  const [row, setRow] = useState<string | null>(null);
  return (
    <ActivityPointer.Provider value={{ row, setRow }}>
      <ul {...props} />
    </ActivityPointer.Provider>
  );
}

/** The enclosing row owns keyboard focus, so a chart adds no focusable element inside a button. */
export function ActivityRow({
  chart,
  ...props
}: Omit<ComponentProps<"button">, "type" | "onFocus" | "onBlur" | "onKeyDown"> & {
  chart: { range: Range; starts: readonly number[] };
}) {
  const t = useMessages(messages);
  const pointer = useContext(ActivityPointer);
  const id = useId();
  const setPointerRow = pointer?.setRow;
  useEffect(
    () => () => {
      setPointerRow?.((current) => (current === id ? null : current));
    },
    [id, setPointerRow],
  );
  const [hovered, setHovered] = useState<number | null>(null);
  const [keyboardColumn, setKeyboardColumn] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [announcement, setAnnouncement] = useState<HTMLSpanElement | null>(null);
  const daily = chart.range === "day";
  const last = chart.starts.length - 1;
  const pointed = !pointer || pointer.row === id ? hovered : null;
  const obscured = pointer?.row != null && pointer.row !== id;
  return (
    <ActivityColumn.Provider
      value={{
        hovered: dismissed || obscured ? null : (pointed ?? keyboardColumn),
        setHovered: (column) => {
          setHovered(column);
          pointer?.setRow((current) => (column === null ? (current === id ? null : current) : id));
          if (column !== null) setDismissed(false);
        },
        announcement,
      }}
    >
      <button
        {...props}
        type="button"
        aria-description={daily ? t.projectChartKeys : undefined}
        onFocus={() => {
          if (daily) {
            pointer?.setRow((current) => (current === id ? current : null));
            setKeyboardColumn(last);
            setDismissed(false);
          }
        }}
        onBlur={() => setKeyboardColumn(null)}
        onKeyDown={(event) => {
          if (!daily) return;
          if (event.key === "Escape") {
            if (obscured || (!dismissed && (pointed !== null || keyboardColumn !== null))) {
              event.preventDefault();
              event.stopPropagation();
              setHovered(null);
              pointer?.setRow(null);
              setDismissed(true);
            }
            return;
          }
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          setDismissed(false);
          setHovered(null);
          pointer?.setRow(null);
          setKeyboardColumn((current) =>
            Math.max(0, Math.min(last, (pointed ?? current ?? last) + (event.key === "ArrowLeft" ? -1 : 1))),
          );
        }}
      />
      <span
        ref={setAnnouncement}
        className="visually-hidden"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      />
    </ActivityColumn.Provider>
  );
}

/** The live text belongs beside the row's button, so it never becomes part of its accessible name. */
export function ActivityAnnouncement({ detail }: { detail: string }) {
  const shared = useContext(ActivityColumn);
  if (shared) return shared.announcement ? createPortal(detail, shared.announcement) : null;
  return (
    <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {detail}
    </span>
  );
}

/** Standalone charts keep their pointer interaction; a row shares that same column with its keys. */
export function useActivityColumn(): Column {
  const shared = useContext(ActivityColumn);
  const [hovered, setHovered] = useState<number | null>(null);
  return shared ?? { hovered, setHovered };
}
