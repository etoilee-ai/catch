import type { ButtonHTMLAttributes, ReactNode } from "react";

import "./Button.css";
import { useShownWait } from "./pending";
import { Spinner } from "./Spinner";

/**
 * Strong workflow actions, quieter local submissions, and their alternatives share states. While
 * `pending`, the action the button started is still running: it keeps its label, turns a spinner
 * before it and takes no second press. It stays focusable, marked `aria-disabled`, so keyboard focus
 * does not fall back to the page while it waits; a press, a form's Enter included, does nothing.
 * The guard and `aria-busy` start at once; the spinner only once the wait is long enough to see
 * (`useShownWait`), in place of `icon` when the button has one.
 */
export function Button({
  small = false,
  variant = "secondary",
  pending = false,
  icon,
  disabled,
  children,
  onClick,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
  small?: boolean;
  variant?: "primary" | "tonal" | "secondary" | "ghost";
  pending?: boolean;
  /** Drawn before the label; a shown wait's spinner takes its place while the action runs. */
  icon?: ReactNode;
}) {
  // A result icon, such as a copy's check mark, replaces a spinner still in its minimum time.
  const spinning = useShownWait(pending) && (pending || !icon);
  return (
    <button
      type="button"
      {...props}
      disabled={pending ? undefined : disabled}
      aria-disabled={pending || props["aria-disabled"]}
      aria-busy={pending || props["aria-busy"]}
      onClick={pending ? (event) => event.preventDefault() : onClick}
      className="button"
      data-variant={variant}
      data-size={small ? "small" : undefined}
      data-pending={pending || undefined}
    >
      {spinning ? <Spinner /> : icon}
      {children}
    </button>
  );
}
