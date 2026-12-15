import type { KeyboardEvent } from "react";

/** Radio groups and horizontal tabs move selection with focus and remain a single Tab stop. */
export function navigateChoice(event: KeyboardEvent<HTMLDivElement>, role: "radio" | "tab") {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing)
    return;
  const key = event.key;
  const previous = key === "ArrowLeft" || (role === "radio" && key === "ArrowUp");
  const next = key === "ArrowRight" || (role === "radio" && key === "ArrowDown");
  if (!previous && !next && key !== "Home" && key !== "End") return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(`button[role="${role}"]`),
  );
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const target =
    key === "Home"
      ? 0
      : key === "End"
        ? buttons.length - 1
        : (index + (previous ? -1 : 1) + buttons.length) % buttons.length;
  buttons[target]?.focus();
  buttons[target]?.click();
}
