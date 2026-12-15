import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Icon } from "./Icon";
import { useShortcut } from "./keyboard";
import { MoreMenu } from "./MoreMenu";
import "./SplitButton.css";

export interface SplitAction {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

/**
 * The design's 「接着做 ▾」: the main action in the brand's gradient, and beside it a ▾ that opens
 * the other ways to do it. `menuLabel` names the ▾ for screen readers.
 */
interface SplitButtonProps {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  subdued?: boolean;
  menuOnly?: boolean;
  menuLabel: string;
  actions: SplitAction[];
}

export function SplitButton(props: SplitButtonProps) {
  return props.menuOnly ? (
    <MoreMenu label={props.menuLabel} items={props.actions} toolbar />
  ) : (
    <SplitActionButton {...props} />
  );
}

function focusOption(menu: HTMLDivElement | null, key: string, target: EventTarget) {
  const options = Array.from(menu?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
  if (key === "Home") return options[0]?.focus();
  if (key === "End") return options[options.length - 1]?.focus();
  const index = options.indexOf(target as HTMLButtonElement);
  const next =
    index < 0
      ? key === "ArrowUp"
        ? options.length - 1
        : 0
      : (index + (key === "ArrowUp" ? -1 : 1) + options.length) % options.length;
  options[next]?.focus();
}

function SplitActionButton({
  label,
  onClick,
  disabled = false,
  subdued = false,
  menuLabel,
  actions,
}: SplitButtonProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const openAt = useRef<"first" | "last">("first");
  const closeToTrigger = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useLayoutEffect(() => {
    if (!open) return;
    const options = popup.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
    const target = openAt.current === "last" ? options?.[options.length - 1] : options?.[0];
    target?.focus();
    openAt.current = "first";
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [open]);
  // WebKit does not focus a button on click, so the Escape that closes the menu may come from
  // anywhere on the page. It listens on the document, ahead of the window, and marks the press
  // handled, so the page's own Escape (closing a pane) waits for the next one.
  useShortcut(
    { key: "Escape" },
    open
      ? (event) => {
          // An open dialog, such as an image opened from the transcript, closes first.
          if (event.target instanceof Element && event.target.closest("dialog[open]")) return;
          event.preventDefault();
          closeToTrigger();
        }
      : null,
    "document",
  );
  return (
    <div
      className="split-button"
      data-subdued={subdued || disabled || undefined}
      ref={root}
      onBlur={(event) => {
        // WebKit can blur to nowhere on a pointer click inside the menu.
        if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget))
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Tab" && open) {
          closeToTrigger();
          return;
        }
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing)
          return;
        if (!open && event.target !== trigger.current) return;
        if (
          event.key !== "ArrowDown" &&
          event.key !== "ArrowUp" &&
          (!open || (event.key !== "Home" && event.key !== "End"))
        )
          return;
        event.preventDefault();
        if (open) focusOption(popup.current, event.key, event.target);
        else {
          openAt.current = event.key === "ArrowUp" ? "last" : "first";
          setOpen(true);
        }
      }}
    >
      <div className="split-button-pill">
        <button type="button" className="split-button-main" onClick={onClick} disabled={disabled}>
          {label}
        </button>
        <button
          type="button"
          className="split-button-more"
          ref={trigger}
          aria-label={menuLabel}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            if (open) closeToTrigger();
            else setOpen(true);
          }}
        >
          <Icon size={10} stroke={2.4}>
            <path d="M6 9l6 6 6-6" />
          </Icon>
        </button>
      </div>
      {open && (
        <div className="split-button-menu" ref={popup} role="menu" aria-label={menuLabel}>
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="split-button-option"
              disabled={action.disabled}
              onClick={() => {
                closeToTrigger();
                action.onSelect();
              }}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
