import { useEffect, useEffectEvent, type KeyboardEvent } from "react";

import { isMac } from "../lib/platform";

const NOT_TEXT = new Set([
  "button",
  "checkbox",
  "radio",
  "submit",
  "reset",
  "range",
  "color",
  "file",
  "image",
]);

/** Whether keys typed at `target` edit text, so page shortcuts leave them to it. */
export function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !NOT_TEXT.has(target.type);
}

/**
 * ↑ and ↓ move focus between `items` in `list`, the way a list of rows reads; Enter and Space stay
 * with the focused button. An optional row maps sibling controls to their row button. Returns whether it moved.
 */
export function moveFocus(event: KeyboardEvent<HTMLElement>, items: string, row?: string): boolean {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing)
    return false;
  const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(items));
  const from = all.findIndex(
    (item) =>
      item.contains(document.activeElement) ||
      (row !== undefined && item.closest(row)?.contains(document.activeElement)),
  );
  const to = from === -1 ? 0 : from + (event.key === "ArrowDown" ? 1 : -1);
  const next = all[Math.max(0, Math.min(all.length - 1, to))];
  if (next === undefined) return false;
  event.preventDefault();
  next.focus();
  next.scrollIntoView({ block: "nearest" });
  return true;
}

/**
 * Whether the platform's command modifier, and not the other of ⌘ and Ctrl, is held: ⌘ on macOS,
 * Ctrl elsewhere. Never both, because on macOS Ctrl+K, Ctrl+F and the like are text fields' own
 * editing keys.
 */
export function isCommand(event: globalThis.KeyboardEvent): boolean {
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/**
 * A key listened for across the page. With `command` it counts only with the platform's command
 * modifier (`isCommand`) and without Alt; without it, the handler judges any modifiers held.
 */
export type Shortcut = { key: string; command?: boolean; event?: "keydown" | "keyup" };

/**
 * Calls `run` for each press (or release with `event: "keyup"`) of `shortcut` that no earlier handler
 * has taken and no input method is composing; `null` listens not. `run` decides whether the press is its own and then calls
 * `preventDefault`, which also tells the handlers after it that the press is taken. A handler that
 * must come before the window's listens on the document, which a press reaches first.
 *
 * Page-wide key listeners live only here (tests/keydown-listeners.test.ts), so every shortcut
 * follows the same modifier rule.
 */
export function useShortcut(
  shortcut: Shortcut,
  run: ((event: globalThis.KeyboardEvent) => void) | null,
  on: "window" | "document" = "window",
) {
  const onKey = useEffectEvent((event: Event) => {
    if (!(event instanceof globalThis.KeyboardEvent)) return;
    if (run === null || event.defaultPrevented || event.isComposing) return;
    if (event.key.toLowerCase() !== shortcut.key.toLowerCase()) return;
    if (shortcut.command && (!isCommand(event) || event.altKey)) return;
    run(event);
  });
  const listening = run !== null;
  const eventType = shortcut.event ?? "keydown";
  useEffect(() => {
    if (!listening) return;
    const target = on === "document" ? document : window;
    if (eventType === "keyup") {
      target.addEventListener("keyup", onKey);
      return () => target.removeEventListener("keyup", onKey);
    }
    target.addEventListener("keydown", onKey);
    return () => target.removeEventListener("keydown", onKey);
  }, [listening, on, eventType]);
}

/**
 * ⌘C on macOS, Ctrl+C elsewhere, asking for the focused thing's text rather than for selected text:
 * nothing is selected and focus is not in a text field, so the system's copy has nothing to do.
 */
export function isCopyShortcut(event: globalThis.KeyboardEvent): boolean {
  if (!isCommand(event) || event.altKey || event.shiftKey || event.repeat) return false;
  if (event.key.toLowerCase() !== "c" || event.defaultPrevented || event.isComposing) return false;
  const target = event.target instanceof Element ? event.target : null;
  // A dialog, native or drawn as one (the project's purpose panel), is not the page's subject.
  if (isTextEntry(target) || target?.closest("dialog[open], [role='dialog'], [role='alertdialog']"))
    return false;
  const selection = window.getSelection();
  return selection === null || selection.isCollapsed;
}

/** Calls `copy` on ⌘C / Ctrl+C anywhere on the page while `isCopyShortcut` holds; `null` listens not. */
export function useCopyShortcut(copy: (() => void) | null) {
  useShortcut(
    { key: "c", command: true },
    copy &&
      ((event) => {
        if (!isCopyShortcut(event)) return;
        event.preventDefault();
        copy();
      }),
  );
}
