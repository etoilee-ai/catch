import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Icon } from "./Icon";
import { useShownWait } from "./pending";
import { Spinner } from "./Spinner";
import "./MoreMenu.css";

export type MoreItem =
  | {
      id?: string;
      label: string;
      onSelect: () => void;
      quiet?: boolean;
      checked?: boolean;
      disabled?: boolean;
      disabledReason?: string;
    }
  | "divider";

function MoreMenuOption({
  item,
  floating,
  close,
}: {
  item: Exclude<MoreItem, "divider">;
  floating: boolean;
  close: () => void;
}) {
  return (
    <button
      type="button"
      role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={item.checked}
      disabled={item.disabled}
      aria-disabled={item.disabledReason !== undefined || undefined}
      aria-label={item.label}
      aria-description={item.disabledReason}
      className="more-menu-item"
      data-quiet={item.quiet || undefined}
      tabIndex={floating ? -1 : undefined}
      onClick={(event) => {
        if (item.disabled || item.disabledReason !== undefined) return;
        if (item.checked === undefined) close();
        else event.currentTarget.focus();
        item.onSelect();
      }}
    >
      <span className="more-menu-label">
        {item.label}
        {item.disabledReason !== undefined && <span className="more-menu-hint">{item.disabledReason}</span>}
      </span>
      {item.checked && (
        <Icon size={12} stroke={2.4}>
          <path d="M5 12l5 5 9-10" />
        </Icon>
      )}
    </button>
  );
}

function positionMenu(menu: HTMLDivElement, anchor: HTMLButtonElement) {
  const gap = Number.parseFloat(getComputedStyle(menu).getPropertyValue("--space-2"));
  const trigger = anchor.getBoundingClientRect();
  const { width, height } = menu.getBoundingClientRect();
  const left = Math.max(gap, Math.min(trigger.right - width, window.innerWidth - width - gap));
  const above = trigger.top - 2 * gap;
  const below = window.innerHeight - trigger.bottom - 2 * gap;
  const openAbove = below < height && above > below;
  const available = Math.max(0, openAbove ? above : below);
  const top = openAbove ? trigger.top - gap - Math.min(height, available) : trigger.bottom + gap;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.maxHeight = `${available}px`;
}

function focusMenuOption(menu: HTMLDivElement | null, target: EventTarget, down: boolean) {
  const buttons = Array.from(
    menu?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? [],
  );
  const index = buttons.findIndex((button) => button === target);
  const next = index < 0 ? 0 : (index + (down ? 1 : buttons.length - 1)) % buttons.length;
  buttons[next]?.focus();
}

/** The ··· menu for secondary actions and options, with a check beside options that are on. */
export function MoreMenu({
  label,
  items,
  toolbar = false,
  floating = false,
  disabled = false,
  pending = false,
}: {
  label: string;
  items: MoreItem[];
  toolbar?: boolean;
  /** Keep the menu in the viewport when its trigger is inside a scrollable panel. */
  floating?: boolean;
  disabled?: boolean;
  /** The selected action is still running; keep focus on the trigger and prevent reopening. */
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const spinning = useShownWait(pending);
  const blocked = disabled || pending;
  if (open && blocked) setOpen(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = popup.current;
    if (!open || !menu || !trigger.current) return;
    if (floating) positionMenu(menu, trigger.current);
    menu
      .querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')
      ?.focus({ preventScroll: floating });
    const closeOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !menu.contains(target)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOutside);
    const closeOnScroll = (event: Event) => {
      if (!menu.contains(event.target as Node)) setOpen(false);
    };
    const closeOnResize = () => setOpen(false);
    if (floating) {
      document.addEventListener("scroll", closeOnScroll, { capture: true, passive: true });
      window.addEventListener("resize", closeOnResize);
    }
    return () => {
      document.removeEventListener("mousedown", closeOutside);
      if (floating) {
        document.removeEventListener("scroll", closeOnScroll, true);
        window.removeEventListener("resize", closeOnResize);
      }
    };
  }, [open, floating]);

  const closeToTrigger = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: floating });
  };

  const menu = open && !blocked && (
    <div
      className="more-menu-popover"
      data-floating={floating || undefined}
      ref={popup}
      role="menu"
      aria-label={label}
    >
      {items.map((item, index) =>
        item === "divider" ? (
          <div key={`divider-${index}`} className="more-menu-divider" role="separator" />
        ) : (
          <MoreMenuOption
            key={item.id ?? item.label}
            item={item}
            floating={floating}
            close={closeToTrigger}
          />
        ),
      )}
    </div>
  );

  return (
    <div
      className="more-menu"
      data-toolbar={toolbar || undefined}
      data-floating={floating || undefined}
      ref={root}
      onMouseDown={(event) => {
        // Keep Escape working if the pointer lands on a disabled item or the popover padding.
        if (open && event.button === 0 && (!floating || (event.target as Element).closest("button"))) {
          event.preventDefault();
        }
      }}
      onBlur={(event) => {
        // WebKit can blur a button to nowhere before clicking it, even inside the menu.
        if (
          event.relatedTarget !== null &&
          !event.currentTarget.contains(event.relatedTarget) &&
          !popup.current?.contains(event.relatedTarget)
        ) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Tab" && open && floating) {
          closeToTrigger();
        } else if (event.key === "Escape" && open) {
          event.stopPropagation();
          closeToTrigger();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (!open && !blocked) {
            setOpen(true);
            return;
          }
          focusMenuOption(popup.current, event.target, event.key === "ArrowDown");
        }
      }}
    >
      <button
        type="button"
        className="more-menu-trigger"
        ref={trigger}
        disabled={pending ? undefined : disabled}
        aria-disabled={pending || undefined}
        aria-busy={pending || undefined}
        data-pending={pending || undefined}
        aria-label={label}
        title={toolbar || floating ? label : undefined}
        aria-haspopup="menu"
        aria-expanded={open && !blocked}
        onClick={() => {
          if (blocked) return;
          if (open) closeToTrigger();
          else setOpen(true);
        }}
      >
        {spinning ? (
          <Spinner />
        ) : toolbar || floating ? (
          <Icon size={16}>
            <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth={3.5} />
          </Icon>
        ) : (
          "···"
        )}
      </button>
      {floating && menu ? createPortal(menu, document.body) : menu}
    </div>
  );
}
