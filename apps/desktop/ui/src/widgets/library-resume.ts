import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useHistory, type ReadingPosition as Position } from "./library-history";

const storageKey = "catch.library.bookmarks.v1";

function valid(row: Position) {
  return (
    row &&
    typeof row.id === "string" &&
    /^[0-9a-f]{32}$/u.test(row.id) &&
    [row.top, row.first, row.block, row.offset].every(Number.isFinite) &&
    Array.isArray(row.logs) &&
    row.logs.every(Number.isSafeInteger) &&
    (row.expandedCode === undefined ||
      (Array.isArray(row.expandedCode) && row.expandedCode.every(Number.isSafeInteger)))
  );
}
function read(): Position[] {
  try {
    const rows = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(rows) ? rows.filter(valid) : [];
  } catch {
    return [];
  }
}

// Only opaque manifest identifiers and numeric coordinates. Never persist paths or snippets.
function write(position: Position) {
  if (!valid(position)) return;
  try {
    const rows = read().filter((row) => row.id !== position.id);
    localStorage.setItem(
      storageKey,
      JSON.stringify(position.top > 0 ? [position, ...rows].slice(0, 64) : rows),
    );
  } catch {
    // Storage may be disabled or full. The window still has its in-memory history.
  }
}

const groups = "[data-first]";
const blocks = ".library-message .library-markdown > *";
function capturePosition(view: HTMLElement, id: string): Position {
  const top = view.scrollTop;
  const edge = view.getBoundingClientRect().top;
  const items = view.querySelectorAll<HTMLElement>(groups);
  let slot = -1;
  // Message groups are ordered and non-overlapping, including in user-only mode.
  let high = items.length;
  while (slot + 1 < high) {
    const mid = Math.floor((slot + high) / 2);
    if (items[mid]!.getBoundingClientRect().top <= edge + 32) slot = mid;
    else high = mid;
  }
  const group = items[slot];
  const parts = group?.querySelectorAll<HTMLElement>(blocks);
  let block = -1;
  if (parts)
    for (const [index, item] of parts.entries()) {
      if (!item.getClientRects().length) continue;
      if (item.getBoundingClientRect().top > edge + 8) break;
      block = index;
    }
  const anchor = parts?.[block] ?? group;
  const logs = Array.from(view.querySelectorAll<HTMLDetailsElement>("details[data-log][open]"), (item) =>
    Number(item.dataset.log),
  );
  const expandedCode: number[] = [];
  view.querySelectorAll<HTMLDetailsElement>("details[data-code-fold]").forEach((el, i) => {
    if (el.open) expandedCode.push(i);
  });
  return {
    expandedCode,
    id,
    top,
    first: Number(group?.dataset.first ?? -1),
    block,
    offset: anchor ? anchor.getBoundingClientRect().top - edge : 0,
    logs,
  };
}

function restoreFolds(view: HTMLElement, { logs, expandedCode }: Position) {
  const openedCode = new Set(expandedCode);
  view.querySelectorAll<HTMLDetailsElement>("details[data-code-fold]").forEach((el, i) => {
    el.open = openedCode.has(i);
  });
  const open = new Set(logs);
  view.querySelectorAll<HTMLDetailsElement>("details[data-log]").forEach((item) => {
    item.open = open.has(Number(item.dataset.log));
  });
}

// Plain Markdown has no message IDs. Keep a live block only across the layout change.
function plainAnchor(view: HTMLElement) {
  const content = view.querySelector<HTMLElement>(":scope > .library-markdown");
  if (!content || !view.scrollTop) return;
  const edge = view.getBoundingClientRect().top;
  const children = content.children;
  let lo = 0,
    hi = children.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (children[mid]!.getBoundingClientRect().top <= edge + 1) lo = mid + 1;
    else hi = mid;
  }
  const block = children[lo - 1];
  if (!block) return;
  return { block, offset: block.getBoundingClientRect().top - edge };
}

export function findOrigin(view: HTMLElement) {
  const saved = capturePosition(view, "");
  const anchor = saved.first < 0 ? plainAnchor(view) : undefined;
  const code = Array.from(view.querySelectorAll("pre"), (el) => ({ el, left: el.scrollLeft }));
  return {
    saved,
    restore: () => {
      restoreFolds(view, saved);
      for (const { el, left } of code) if (el.isConnected) el.scrollLeft = left;
      if (anchor && view.contains(anchor.block)) {
        view.scrollTop +=
          anchor.block.getBoundingClientRect().top - view.getBoundingClientRect().top - anchor.offset;
      } else restore(view, saved);
    },
  };
}

function restore(view: HTMLElement, row: Position) {
  const group = view.querySelector<HTMLElement>('[data-first="' + row.first + '"]');
  const part = group?.querySelectorAll<HTMLElement>(blocks)[row.block];
  const anchor = part?.getClientRects().length ? part : group;
  if (row.top > 0 && anchor) {
    view.scrollTop += anchor.getBoundingClientRect().top - view.getBoundingClientRect().top - row.offset;
  } else view.scrollTop = row.top;
}

export function useLibraryResume(
  scroll: RefObject<HTMLDivElement | null>,
  id: string,
  ready: boolean,
  origin: RefObject<ReturnType<typeof findOrigin> | null>,
) {
  const { positions } = useHistory();
  const followRef = useRef(false);
  const [resumed, setResumed] = useState<number | null>(null);
  useLayoutEffect(() => {
    const view = scroll.current;
    if (!ready || !view) return;
    const saved = positions.get(id) ?? read().find((row) => row.id === id);
    if (saved) restoreFolds(view, saved);
    const position = () => {
      if (saved) restore(view, saved);
      followRef.current = view.scrollHeight - view.scrollTop - view.clientHeight <= 2;
    };
    position();

    // The outline resolves after the document mounts and may reflow the first screen.
    let restoredTop: number | undefined;
    const frame = requestAnimationFrame(() => {
      position();
      restoredTop = view.scrollTop;
      setResumed(saved && saved.top > 0 && view.scrollTop > 0 ? saved.first : null);
    });
    let timer: number | undefined;
    const save = () => {
      window.clearTimeout(timer);
      if (!view.clientHeight) return;
      const row = origin.current ? { ...origin.current.saved, id } : capturePosition(view, id);
      positions.set(id, row);
      write(row);
    };
    const schedule = () => {
      if (origin.current) return;
      if (restoredTop !== undefined && Math.abs(restoredTop - view.scrollTop) > view.clientHeight / 2) {
        restoredTop = undefined;
        setResumed(null);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(save, 250);
    };
    view.addEventListener("scroll", schedule);
    view.addEventListener("toggle", schedule, true);
    window.addEventListener("pagehide", save);
    return () => {
      cancelAnimationFrame(frame);
      view.removeEventListener("scroll", schedule);
      view.removeEventListener("toggle", schedule, true);
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [scroll, positions, id, ready, origin]);
  return {
    followRef,
    resumed,
    toTop: () => {
      scroll.current?.scrollTo({ top: 0 });
      setResumed(null);
    },
  };
}
