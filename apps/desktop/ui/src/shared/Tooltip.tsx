import { useEffect, useId, useState, type ReactNode } from "react";

import { isTextEntry, useShortcut } from "./keyboard";

import "./Tooltip.css";

export type TooltipHover = { onMouseEnter: () => void; onMouseLeave: () => void };

/**
 * The design's card for what a list leaves out, such as the sentence an artifact came from: it shows
 * while the pointer is over its trigger or the trigger has keyboard focus, unless dismissed.
 * `children` renders the trigger and gets the card's id for `aria-describedby`; the card stays in the
 * document while hidden so it describes the trigger even then. `hiddenContent` can supply a plain
 * description while hidden and defer rich content until shown.
 *
 * `placement` puts the card below or above; `span` stretches it over the trigger's width (the rail's
 * Agent card) instead of fitting its content. `hint` is the small one-line variant for an icon
 * button, centred over it.
 * `hoverOnChild` lets a child limit pointer activation to a smaller part of the focusable trigger.
 */
export function Tooltip({
  content,
  hiddenContent = content,
  children,
  placement = "below",
  span = false,
  hint = false,
  align,
  className,
  hoverOnChild = false,
  dismissOnEscape = false,
}: {
  content: ReactNode;
  hiddenContent?: ReactNode;
  children: (describedBy: string, hover?: TooltipHover) => ReactNode;
  placement?: "below" | "above";
  span?: boolean;
  hint?: boolean;
  /** Keep a short hint inside a row when its trigger is at the row's trailing edge. */
  align?: "end";
  className?: string;
  hoverOnChild?: boolean;
  /** Dismiss a focusable informational card before the surrounding pane handles Escape. */
  dismissOnEscape?: boolean;
}) {
  const id = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [escapeHeld, setEscapeHeld] = useState(false);
  const shown = (hovered || focused) && !dismissed;
  const dismiss = (event: globalThis.KeyboardEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      isTextEntry(target) ||
      target?.closest("dialog[open], [role='dialog'], [role='alertdialog'], [role='menu']")
    )
      return;
    if (event.repeat) {
      if (escapeHeld) event.preventDefault();
      return;
    }
    setEscapeHeld(false);
    if (shown) {
      event.preventDefault();
      setEscapeHeld(true);
      setDismissed(true);
    }
  };
  useShortcut(
    { key: "Escape" },
    dismissOnEscape && (hovered || focused || escapeHeld) ? dismiss : null,
    "document",
  );
  useShortcut({ key: "Escape", event: "keyup" }, escapeHeld ? () => setEscapeHeld(false) : null, "document");
  useEffect(() => {
    if (!escapeHeld) return;
    const release = () => setEscapeHeld(false);
    window.addEventListener("blur", release);
    return () => window.removeEventListener("blur", release);
  }, [escapeHeld]);
  const hover = {
    onMouseEnter: () => {
      setHovered(true);
      setDismissed(false);
    },
    onMouseLeave: () => setHovered(false),
  };
  return (
    <div
      className={className === undefined ? "tooltip-anchor" : `tooltip-anchor ${className}`}
      onMouseEnter={hoverOnChild ? undefined : hover.onMouseEnter}
      onMouseLeave={hover.onMouseLeave}
      onPointerDown={() => setFocused(false)}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) {
          setFocused(true);
          setDismissed(false);
        }
      }}
      onBlur={() => setFocused(false)}
      onKeyDown={(event) => {
        if (dismissOnEscape && focused && event.key === "Escape") dismiss(event.nativeEvent);
      }}
    >
      {children(id, hoverOnChild ? hover : undefined)}
      <div
        role="tooltip"
        id={id}
        className="tooltip"
        data-placement={placement}
        data-span={span || undefined}
        data-hint={hint || undefined}
        data-align={align}
        hidden={!shown}
      >
        {shown ? content : hiddenContent}
      </div>
    </div>
  );
}
