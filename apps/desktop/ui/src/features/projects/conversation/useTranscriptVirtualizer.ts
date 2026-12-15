import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type VirtualItem,
} from "@tanstack/react-virtual";
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useWorkReadingAnchor } from "./useWorkReadingAnchor";
import { transcriptAnchor, type TranscriptMode, type TranscriptRow } from "./transcriptRows";

type Navigation = { index: number; offset: number } | { index: number; align: "start" | "center" } | "end";
type RowLayout = Pick<VirtualItem, "key" | "index" | "start">;
type View = { entries: TranscriptRow[]; rows: RowLayout[]; total: number; showJump: boolean };
interface TranscriptNavigation {
  mode: TranscriptMode;
  runtime: string | null;
  match?: string;
  findRevision?: number;
  sourceId?: string;
}
type TranscriptState = TranscriptNavigation & { entries: TranscriptRow[] };
type ScrollPosition = { top: number; written?: number };
/** `scrollHeight:clientHeight` at the previous scroll event and when the reader last moved the transcript. */
type ScrollSeen = { size: string; input: number };
interface ScrollReader {
  position: RefObject<ScrollPosition>;
  seen: RefObject<ScrollSeen>;
  follow: RefObject<boolean>;
  cancelNavigation: () => void;
  setFollow: (next: boolean) => void;
}
const endTolerance = 1;
// Keyboard and scrollbar scrolling keep moving for a few frames after the input that started them.
const readerInputWindow = 300;

function distanceFromEnd(element: HTMLDivElement): number {
  return element.scrollHeight - element.clientHeight - element.scrollTop;
}

export function useTranscriptVirtualizer(
  scroll: RefObject<HTMLDivElement | null>,
  entries: TranscriptRow[],
  { mode, runtime, match, findRevision, sourceId }: TranscriptNavigation,
) {
  const follow = useRef(true);
  const interaction = useRef(0);
  const position = useRef<ScrollPosition>({ top: 0 });
  const seen = useRef<ScrollSeen>({ size: "", input: -Infinity });
  const paddingTop = useRef(0);
  const [view, setView] = useState<View>({ entries: [], rows: [], total: 0, showJump: false });
  const previous = useRef<TranscriptState>({
    entries: [],
    mode,
    runtime,
  });
  const awaitingCard = useRef<string | undefined>(undefined);
  const pending = useRef<Navigation | undefined>(undefined);
  const mounted = useRef(false);
  const committing = useRef(false);
  const keyForIndex = useCallback((index: number) => entries[index]?.id ?? index, [entries]);

  const virtualizer = useRef<Virtualizer<HTMLDivElement, HTMLDivElement>>(null);
  const { bookmark, restore: restoreBookmark } = useBookmark(virtualizer, follow, paddingTop);
  const setFollow = useCallback((next: boolean) => {
    const virtual = virtualizer.current;
    if (!virtual || follow.current === next) return;
    follow.current = next;
    virtual.setOptions({
      ...virtual.options,
      anchorTo: next ? "end" : "start",
      followOnAppend: next,
    });
    virtual.options.onChange?.(virtual, false);
  }, []);
  const cancelNavigation = useCallback(() => {
    interaction.current++;
    awaitingCard.current = undefined;
    pending.current = undefined;
    position.current.written = undefined;
    virtualizer.current?.cancelScroll();
  }, []);

  useLayoutEffect(() => {
    const virtual = new Virtualizer<HTMLDivElement, HTMLDivElement>({
      count: 0,
      getScrollElement: () => scroll.current,
      estimateSize: () => 120,
      overscan: 5,
      observeElementOffset: (instance, notify) =>
        observeElementOffset(instance, (offset, scrolling) => {
          const viewport = instance.scrollElement;
          const reader = { position, seen, follow, cancelNavigation, setFollow };
          const restore = scrolling && viewport ? readScroll(viewport, offset, reader) : false;
          notify(offset, scrolling);
          if (restore) instance.scrollToEnd();
        }),
      observeElementRect: (instance, notify) =>
        observeElementRect(instance, (rect) => {
          const viewport = instance.scrollElement;
          if (!viewport) return;
          const styles = getComputedStyle(viewport);
          paddingTop.current = parseFloat(styles.paddingTop);
          const height = Math.max(0, rect.height - paddingTop.current - parseFloat(styles.paddingBottom));
          const previousHeight = instance.scrollRect?.height;
          notify({ width: rect.width, height });
          // Composer and window resizing can move the bottom without resizing any rows.
          if (mounted.current && follow.current && previousHeight !== height) instance.scrollToEnd();
        }),
      scrollToFn: (offset, options, instance) => {
        const viewport = instance.scrollElement;
        if (!viewport) return;
        const before = viewport.scrollTop;
        elementScroll(offset, options, instance);
        // Navigation and height corrections generate scroll events too.
        if (viewport.scrollTop !== before) {
          position.current = { top: viewport.scrollTop, written: viewport.scrollTop };
        }
      },
      onChange: (instance, sync) => {
        const snapshot = measuredView(instance, previous.current.entries, follow.current);
        if (sync && !committing.current) flushSync(() => setView(snapshot));
        else setView(snapshot);
      },
    });
    virtual.shouldAdjustScrollPositionOnItemSizeChange = adjustRowSize(paddingTop);
    virtualizer.current = virtual;
    mounted.current = false;
    const dispose = virtual._didMount();
    return () => {
      virtualizer.current = null;
      dispose();
    };
  }, [cancelNavigation, scroll, setFollow]);

  useLayoutEffect(() => {
    const virtual = virtualizer.current;
    if (!virtual) return;
    const before = previous.current;
    const viewport = scroll.current;
    const viewChanged = mode !== before.mode || runtime !== before.runtime || (before.match && !match);
    const next = { entries, mode, runtime, match, findRevision, sourceId };
    const saved = restoreBookmark(entries);
    if (saved || viewChanged || match || sourceId !== awaitingCard.current) awaitingCard.current = undefined;
    const target = saved ?? jumpTarget(before, next, awaitingCard);
    if (target) {
      follow.current = target === "end";
      virtual.cancelScroll();
      pending.current = target;
    } else if (viewport && before.entries !== entries) {
      const offset = Math.max(0, viewport.scrollTop - paddingTop.current);
      const top = virtual.getVirtualItemForOffset(offset);
      if (follow.current) {
        // Compact mode can remove interim rows and add a turn summary in the same update.
        if (viewChanged || before.entries.some((entry, index) => entry.id !== entries[index]?.id)) {
          pending.current = "end";
        }
      } else if (
        top &&
        (viewChanged ||
          before.entries.slice(0, top.index + 1).some((entry, index) => entry.id !== entries[index]?.id))
      ) {
        const index = transcriptAnchor(before.entries, entries, top.index);
        if (index !== -1) {
          pending.current = { index, offset: entries[index]?.id === top.key ? offset - top.start : 0 };
        }
      }
    }
    previous.current = next;
    virtual.setOptions({
      ...virtual.options,
      count: entries.length,
      getItemKey: keyForIndex,
      anchorTo: follow.current ? "end" : "start",
      followOnAppend: follow.current,
      scrollEndThreshold: endTolerance,
    });
    virtual.options.onChange?.(virtual, false);
  }, [entries, findRevision, keyForIndex, match, mode, sourceId, runtime, scroll, restoreBookmark]);

  useLayoutEffect(() => {
    const virtual = virtualizer.current;
    if (!virtual) return;
    connectRows(virtual, scroll.current, committing, !mounted.current);
    if (view.entries !== entries || entries.length === 0) return;
    const target = pending.current;
    pending.current = undefined;
    if (target) navigate(virtual, target, paddingTop.current);
    else if (!mounted.current && follow.current) virtual.scrollToEnd();
    mounted.current = true;
  });

  const measure = useCallback(
    (element: HTMLDivElement | null) => measureRow(element, virtualizer, committing),
    [],
  );

  useWorkReadingAnchor(
    scroll,
    view.entries,
    JSON.stringify([mode, runtime, match, findRevision, sourceId]),
    interaction,
    (delta) => compensateWork(delta, virtualizer, scroll, follow, pending),
  );
  return {
    ...view,
    bookmark,
    measure,
    cancelNavigation,
    readerInput: () => readerInput(seen, cancelNavigation),
    pauseFollowing: () => changeFollowing(cancelNavigation, setFollow, false),
    scrollToEnd: () => {
      changeFollowing(cancelNavigation, setFollow, true);
      virtualizer.current?.scrollToEnd();
    },
  };
}

function jumpTarget(
  before: TranscriptState,
  { entries, mode, match, findRevision, sourceId }: TranscriptState,
  awaitingCard: RefObject<string | undefined>,
): Navigation | undefined {
  const findTarget =
    match && (match !== before.match || mode !== before.mode || findRevision !== before.findRevision);
  const sourceTarget = sourceId && sourceId !== before.sourceId;
  if (!findTarget && !sourceTarget && !awaitingCard.current) return;
  const index = entries.findIndex((entry) => entry.id === (findTarget ? match : sourceId));
  if (index === -1) return;
  // A late card below a recorded write can extend the scroll range after the browser
  // clamped the first jump. Retry once unless the reader has taken over.
  // The latest version's card can belong to a later write in the same transcript.
  const hasCard = entries.some((row) => row.artifacts.length > 0);
  if (awaitingCard.current && !hasCard) return;
  awaitingCard.current =
    sourceTarget && !findTarget && !hasCard && entries[index]?.entries[0]?.kind === "tool"
      ? sourceId
      : undefined;
  return { index, align: findTarget ? "center" : "start" };
}

function navigate(
  virtual: Virtualizer<HTMLDivElement, HTMLDivElement>,
  target: Navigation,
  paddingTop: number,
) {
  // scrollToIndex recalculates its destination as rows are measured. Keep the inset across
  // data refreshes until another navigation needs its own alignment.
  const source = target !== "end" && "align" in target && target.align === "start";
  const inset = source ? Math.max(0, (virtual.scrollElement?.clientHeight ?? 0) / 3 - paddingTop) : 0;
  virtual.setOptions({ ...virtual.options, scrollPaddingStart: inset });
  if (target === "end") virtual.scrollToEnd();
  else if ("align" in target) virtual.scrollToIndex(target.index, { align: target.align });
  else {
    const start = virtual.getOffsetForIndex(target.index, "start");
    if (start) virtual.scrollToOffset(start[0] + target.offset + paddingTop);
  }
}

/** Decides whether a scroll event is the reader's; returns true when following must restore the end. */
function readScroll(viewport: HTMLDivElement, offset: number, reader: ScrollReader): boolean {
  // Read the actual input before size corrections can write a different offset.
  const top = Math.max(0, offset);
  const before = reader.position.current;
  reader.position.current = { top };
  const size = `${viewport.scrollHeight}:${viewport.clientHeight}`;
  const resized = size !== reader.seen.current.size;
  const reading = performance.now() - reader.seen.current.input < readerInputWindow;
  reader.seen.current.size = size;
  // The browser can clamp a write when the rendered rows shrink before settling.
  const clamped =
    before.written !== undefined && before.written > viewport.scrollHeight - viewport.clientHeight;
  if (clamped || before.written === top || before.top === top) return false;
  // WebKit also moves the offset up by itself in a frame where the view shrinks as rows arrive
  // (a permission request with the reply). Only the reader's own input leaves the end.
  if (resized && !reading && reader.follow.current && top < before.top) {
    return distanceFromEnd(viewport) > endTolerance;
  }
  reader.cancelNavigation();
  const atEnd = distanceFromEnd(viewport) <= endTolerance;
  if (top < before.top && !atEnd) reader.setFollow(false);
  else if (top > before.top && atEnd) reader.setFollow(true);
  return false;
}

/** Wheel, moving gestures, scrollbar presses and scrolling keys indicate reader movement. */
function readerInput(seen: RefObject<ScrollSeen>, cancel: () => void) {
  seen.current.input = performance.now();
  cancel();
}

function adjustRowSize(paddingTop: RefObject<number>) {
  return (item: VirtualItem, _delta: number, instance: Virtualizer<HTMLDivElement, HTMLDivElement>) => {
    const fold = (instance.scrollOffset ?? 0) - paddingTop.current;
    // A measured row entirely above the reader can change even during backward scroll.
    // A row crossing the fold only needs correction when replacing its initial estimate.
    return instance.itemSizeCache.has(item.key) ? item.end <= fold : item.start < fold;
  };
}

function measureRow(
  element: HTMLDivElement | null,
  virtualizer: RefObject<Virtualizer<HTMLDivElement, HTMLDivElement> | null>,
  committing: RefObject<boolean>,
) {
  committing.current = true;
  try {
    virtualizer.current?.measureElement(element);
  } finally {
    committing.current = false;
  }
}

function connectRows(
  virtual: Virtualizer<HTMLDivElement, HTMLDivElement>,
  viewport: HTMLDivElement | null,
  committing: RefObject<boolean>,
  restoreRows: boolean,
) {
  committing.current = true;
  try {
    virtual._willUpdate();
    // Activity retains the rows but reconnects their refs before this virtualizer exists.
    // Register them again when restoring the conversation so estimates cannot leave gaps.
    if (restoreRows)
      viewport
        ?.querySelectorAll<HTMLDivElement>(".transcript-row")
        .forEach((element) => virtual.measureElement(element));
  } finally {
    committing.current = false;
  }
}

function compensateWork(
  delta: number,
  virtualizer: RefObject<Virtualizer<HTMLDivElement, HTMLDivElement> | null>,
  scroll: RefObject<HTMLDivElement | null>,
  follow: RefObject<boolean>,
  pending: RefObject<Navigation | undefined>,
) {
  const virtual = virtualizer.current;
  const viewport = scroll.current;
  if (delta && virtual && viewport && !follow.current && !pending.current)
    virtual.options.scrollToFn(viewport.scrollTop + delta, {}, virtual);
}

function changeFollowing(cancel: () => void, setFollow: (next: boolean) => void, follow: boolean) {
  cancel();
  setFollow(follow);
}

function measuredView(
  instance: Virtualizer<HTMLDivElement, HTMLDivElement>,
  entries: TranscriptRow[],
  following: boolean,
) {
  const total = instance.getTotalSize();
  const remaining = total - (instance.scrollRect?.height ?? 0) - (instance.scrollElement?.scrollTop ?? 0);
  return {
    entries: entries,
    rows: instance.getVirtualItems().map(({ key, index, start }) => ({ key, index, start })),
    total,
    showJump: !following && remaining > endTolerance,
  };
}
function useBookmark(
  virtualizer: RefObject<Virtualizer<HTMLDivElement, HTMLDivElement> | null>,
  follow: RefObject<boolean>,
  padding: RefObject<number>,
) {
  const request = useRef<{ key?: VirtualItem["key"]; offset: number; end: boolean }>(null);
  function bookmark() {
    const v = virtualizer.current;
    const top = (v?.scrollElement?.scrollTop ?? 0) - padding.current;
    const row = v?.getVirtualItemForOffset(Math.max(0, top));
    const position = { key: row?.key, offset: top - (row?.start ?? 0), end: follow.current };
    return () => {
      request.current = position;
    };
  }
  const restore = useCallback((entries: TranscriptRow[]): Navigation | undefined => {
    const saved = request.current;
    if (!saved) return;
    request.current = null;
    const index = entries.findIndex((entry) => entry.id === saved.key);
    if (saved.end) return "end";
    if (index >= 0) return { index, offset: saved.offset };
  }, []);
  return { bookmark, restore };
}
