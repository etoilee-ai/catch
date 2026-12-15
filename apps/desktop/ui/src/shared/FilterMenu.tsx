import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Icon } from "./Icon";
import { SearchField } from "./SearchField";
import { useShownWait } from "./pending";
import { Spinner } from "./Spinner";
import "./FilterMenu.css";

export interface FilterOption<T extends string = string> {
  value: T;
  label: string;
  hint?: string | undefined;
  /** A mark before the label, such as the project's colour square. */
  mark?: ReactNode;
  /** How many items the option would show. */
  count?: number;
}

function FilterOptions<T extends string>({
  options,
  value,
  choose,
}: {
  options: readonly FilterOption<T>[];
  value: T;
  choose: (value: T) => void;
}) {
  return options.map((option) => (
    <button
      key={option.value}
      type="button"
      role="menuitemradio"
      aria-checked={option.value === value}
      title={option.hint}
      aria-description={option.hint}
      tabIndex={-1}
      className="filter-menu-option"
      onClick={() => choose(option.value)}
    >
      {option.mark}
      <span className="filter-menu-label">{option.label}</span>
      {option.count !== undefined && <span className="filter-menu-count">{option.count}</span>}
      {option.value === value && (
        <span className="filter-menu-check">
          <Icon size={12} stroke={2.4}>
            <path d="M5 12l5 5 9-10" />
          </Icon>
        </span>
      )}
    </button>
  ));
}

function focusOption(root: HTMLDivElement, key: string, target: EventTarget) {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
  if (key === "Home") return buttons[0]?.focus();
  if (key === "End") return buttons[buttons.length - 1]?.focus();
  const index = buttons.indexOf(target as HTMLButtonElement);
  const next =
    index < 0
      ? key === "ArrowDown"
        ? 0
        : buttons.length - 1
      : (index + (key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
}

/**
 * A filter of a list: a button naming the current choice and, when opened, the choices with how
 * many items each shows. The first option is "all"; any other choice, like an open menu, draws the
 * button as set, so a filter in force stands out. `searchLabel` adds a box that narrows long lists of
 * choices, such as projects.
 */
export function FilterMenu<T extends string>({
  options,
  value,
  onChange,
  searchLabel,
  choiceLabel,
  compact = false,
  disabled = false,
  pending = false,
}: {
  options: readonly FilterOption<T>[];
  value: T;
  onChange: (value: T) => void;
  searchLabel?: string;
  /** A collapsed choice group shows its current value and opens from the leading edge. */
  choiceLabel?: string;
  /** A toolbar's filter, a size below a page's own. */
  compact?: boolean;
  disabled?: boolean;
  /** A choice is being applied: retain focus and suppress activation until it settles. */
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const blocked = disabled || pending;
  const spinning = useShownWait(pending);
  if (blocked && open) setOpen(false);
  const [search, setSearch] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const openAt = useRef<"first" | "last" | null>(null);
  useLayoutEffect(() => {
    if (!open || !root.current) return;
    const buttons = root.current.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
    const target =
      openAt.current === "first"
        ? buttons[0]
        : openAt.current === "last"
          ? buttons[buttons.length - 1]
          : (root.current.querySelector<HTMLInputElement>("input") ??
            root.current.querySelector<HTMLButtonElement>('[aria-checked="true"]') ??
            buttons[0]);
    target?.focus();
    openAt.current = null;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [open]);
  const current = options.find((option) => option.value === value) ?? options[0];
  const needle = search.trim().toLowerCase();
  const shown = options.filter((option) => needle === "" || option.label.toLowerCase().includes(needle));
  const closeToTrigger = () => {
    setOpen(false);
    setSearch("");
    trigger.current?.focus();
  };
  const choose = (next: T) => {
    closeToTrigger();
    onChange(next);
  };
  return (
    <div
      className="filter-menu"
      data-choice={choiceLabel !== undefined || undefined}
      ref={root}
      onBlur={(event) => {
        if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
          setSearch("");
        }
      }}
      onKeyDown={(event) => {
        if (blocked) return;
        // Candidate selection belongs to the input method while the user composes a search.
        if (event.nativeEvent.isComposing) return;
        const plain = !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          closeToTrigger();
        } else if (event.key === "Tab" && open) {
          closeToTrigger();
        } else if (plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          if (!open) {
            openAt.current = event.key === "ArrowDown" ? "first" : "last";
            setOpen(true);
            setSearch("");
          } else focusOption(event.currentTarget, event.key, event.target);
        } else if (
          plain &&
          open &&
          (event.key === "Home" || event.key === "End") &&
          !(event.target instanceof HTMLInputElement)
        ) {
          event.preventDefault();
          focusOption(event.currentTarget, event.key, event.target);
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        disabled={pending ? undefined : disabled}
        aria-disabled={pending || undefined}
        aria-busy={pending || undefined}
        data-pending={pending || undefined}
        className="filter-menu-button"
        data-size={compact ? "compact" : undefined}
        data-set={value !== options[0]?.value || open || undefined}
        aria-description={choiceLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (blocked) return;
          setSearch("");
          if (open) closeToTrigger();
          else setOpen(true);
        }}
      >
        {spinning && <Spinner />}
        {current?.mark}
        {current?.label}
        <Icon size={11} stroke={2.2}>
          <path d="M6 9l6 6 6-6" />
        </Icon>
      </button>
      {open && (
        <div className="filter-menu-popover">
          {searchLabel !== undefined && (
            <SearchField small label={searchLabel} value={search} onChange={setSearch} autoFocus />
          )}
          <div role="menu" aria-label={choiceLabel ?? current?.label}>
            <FilterOptions options={shown} value={value} choose={choose} />
          </div>
        </div>
      )}
    </div>
  );
}
