import type { Ref } from "react";
import { Icon } from "./Icon";
import { Spinner } from "./Spinner";
import "./SearchField.css";

/**
 * A search box with the design's magnifier inside it. `small` is the one inside a menu. Without its
 * own placeholder the label stands in: the design names what a box searches only inside it.
 */
export function SearchField({
  label,
  placeholder = label,
  value,
  onChange,
  small = false,
  compact = false,
  prominent = false,
  autoFocus = false,
  inputRef,
  busy,
}: {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  small?: boolean;
  /** A toolbar's box, a size below a page's own. */
  compact?: boolean;
  /** The search page's own box, which the page is about. */
  prominent?: boolean;
  autoFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  /** While what was typed is being searched: a spinner at the box's end, and this read aloud. */
  busy?: string;
}) {
  return (
    <div
      className="search-field"
      onClick={(event) => event.currentTarget.querySelector("input")?.focus()}
      data-size={small ? "small" : compact ? "compact" : prominent ? "prominent" : undefined}
    >
      <Icon size={small ? 12 : 13} stroke={2}>
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-3.5-3.5" />
      </Icon>
      <input
        type="search"
        ref={inputRef}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        // A menu's box takes the typing as soon as the menu opens, as a picker does.
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value)}
      />
      {busy !== undefined && <Spinner label={busy} />}
    </div>
  );
}
