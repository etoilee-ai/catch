import { useEffect, useRef, type RefObject } from "react";

import { isTextEntry, useShortcut } from "../../../shared/keyboard";

/**
 * Escape on the projects page: the first clears the search, the next closes the open conversation
 * or preview and puts focus back on its row. Menus, dialogs, find and other text fields handle
 * their own Escape first. It listens on the window so it works wherever focus is on the page,
 * including after clicking a transcript's text.
 */
export function useBoardEscape({
  search,
  clearSearch,
  paneOpen,
  closePane,
  list,
  searchField,
}: {
  search: string;
  clearSearch: () => void;
  paneOpen: boolean;
  closePane: () => void;
  list: RefObject<HTMLElement | null>;
  searchField: RefObject<HTMLInputElement | null>;
}) {
  // Focus goes back once the pane has closed: in the focus layout and narrow windows the list is
  // hidden until then, and a hidden button cannot take focus.
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (paneOpen || returnTo.current === null) return;
    returnTo.current.focus({ preventScroll: true });
    returnTo.current = null;
  }, [paneOpen]);
  useShortcut({ key: "Escape" }, (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("dialog[open]")) return;
    if (isTextEntry(target) && target !== searchField.current) return;
    // A virtualized child may have consumed the initial press before being removed.
    if (event.repeat) {
      event.preventDefault();
      return;
    }
    if (search !== "") {
      event.preventDefault();
      clearSearch();
    } else if (paneOpen) {
      event.preventDefault();
      // What is open may have no row: its project folded, its artifact among those folded away, or
      // opened from a transcript. The search box is then the list's one fixed control.
      returnTo.current =
        list.current?.querySelector<HTMLElement>(".tree-row[aria-current] button.tree-name") ??
        searchField.current;
      closePane();
    }
  });
}
