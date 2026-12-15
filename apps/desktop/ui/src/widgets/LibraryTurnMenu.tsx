import { useId, useLayoutEffect, useRef, useState } from "react";
import { defineMessages, useMessages } from "../lib/i18n";
import { ListIcon } from "../shared/Icon";
import type { useLibraryOutline } from "./LibraryOutline";
import "./LibraryTurnMenu.css";

const messages = defineMessages({ jump: "跳转到提问" }, { jump: "Jump to question" });
type Turns = NonNullable<ReturnType<typeof useLibraryOutline>["turns"]>;

export function LibraryTurnMenu({ turns, label }: { turns: Turns; label: string }) {
  const t = useMessages(messages);
  const id = useId();
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!open) return;
    const current = menu.current?.querySelector<HTMLButtonElement>("[aria-current]");
    current?.focus({ preventScroll: true });
    current?.scrollIntoView?.({ block: "nearest" });
    function outside(event: PointerEvent) {
      if (!host.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div
      className="library-turn-menu"
      ref={host}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (!open) {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
          return;
        }
        if (event.key === "Escape" || event.key === "Tab") {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
          }
          close();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const items = Array.from(menu.current!.querySelectorAll("button"));
        const from = items.indexOf(event.target as HTMLButtonElement);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : from + (event.key === "ArrowDown" ? 1 : -1);
        items[(next + items.length) % items.length]?.focus();
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-label={t.jump + " · " + label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <ListIcon size={14} />
        <span role="status">{label}</span>
      </button>
      {open && (
        <div ref={menu} id={id} role="menu" aria-label={t.jump}>
          <strong>{t.jump}</strong>
          {turns.labels.map((text, index) => (
            <button
              key={index}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-current={index + 1 === turns.current ? "location" : undefined}
              onClick={() => {
                close();
                turns.move(index + 1 - turns.current);
              }}
            >
              <span aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
              <span>{text}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
