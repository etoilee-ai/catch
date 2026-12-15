import type { useTranscriptVirtualizer } from "./useTranscriptVirtualizer";
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ChatEntry } from "../../../api";
import type { TranscriptMode } from "./transcriptRows";
import { libraryMatches, centerHit } from "../../../widgets/library-matches";

export type Bookmark = () => () => void;

export function useQuestions(
  entries: ChatEntry[],
  mode: TranscriptMode,
  setMode: (mode: TranscriptMode) => void,
  scope: string,
) {
  const bookmark = useRef<Bookmark>(null);
  const [question, setQuestion] = useState<{ id: string; restore: () => void; scope: string }>();
  if (question && question.scope !== scope) setQuestion(undefined);
  const prompts = useMemo(() => {
    const ids = new Set<string>();
    let count = 0;
    let reply = false;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]!;
      if (entry.kind === "assistant" && entry.text) reply = true;
      if (entry.kind === "user") {
        count++;
        if (reply) ids.add(entry.id);
        if (!entry.id.startsWith("steer-")) reply = false;
      }
      if (entry.kind === "context" || entry.kind === "task") reply = false;
    }
    return { count, ids };
  }, [entries]);
  const change = (next: TranscriptMode) => {
    if (next === "mine" && question) question.restore();
    setQuestion(undefined);
    setMode(next);
  };
  return {
    bookmark,
    count: prompts.count,
    change,
    active: question?.id,
    restoreView: () => {
      setQuestion(question);
      setMode(mode);
    },
    reply: (id: string) =>
      mode === "mine" && prompts.ids.has(id)
        ? () => {
            const restore = bookmark.current?.();
            if (!restore) return;
            setQuestion({ id, restore, scope });
            setMode("compact");
          }
        : undefined,
  };
}

export type Questions = ReturnType<typeof useQuestions>;
export type Occurrence = { id: string; ordinal: number; total: number; offset: number; text: string };

export function useOccurrence(
  scroll: RefObject<HTMLDivElement | null>,
  find: { input: string; hit: Occurrence | undefined; findRevision: number } | undefined,
  cancel: () => void,
) {
  const term = find?.input.trim();
  const hit = find?.hit;
  const revision = find?.findRevision;
  const last = useRef<string>("");
  const [source, setSource] = useState<Occurrence>();
  useLayoutEffect(() => {
    const view = scroll.current;
    if (!view || !hit || !term) {
      last.current = "";
      return;
    }
    const row = view.querySelector<HTMLElement>("[data-find-match]");
    const ranges = libraryMatches(
      view,
      term,
      ".message[data-sender] .message-text :is(p,pre,li,h1,h2,h3,h4,h5,h6,td,th)",
    );
    const local = ranges.filter((item) => row?.contains(item.block));
    const current = local.length === hit.total ? local[hit.ordinal] : undefined;
    const supported = typeof Highlight !== "undefined" && CSS.highlights;
    if (supported) {
      const all = new Highlight();
      for (const item of ranges) all.add(item.range);
      CSS.highlights.set("transcript-results", all);
      if (current) {
        CSS.highlights.set("transcript-current", new Highlight(current.range));
        row?.setAttribute("data-precise", "");
      }
    }
    // Markdown syntax and destinations may have no rendered range.
    const fallback = row && (!supported || !current) ? hit : undefined;
    const update = fallback !== source ? requestAnimationFrame(() => setSource(fallback)) : undefined;
    const key = JSON.stringify([hit.id, hit.ordinal, term, revision]);
    const frame =
      current && last.current !== key
        ? requestAnimationFrame(() => {
            const rect = current.range.getBoundingClientRect();
            const pane = view.getBoundingClientRect();
            if (rect.height === 0) return;
            last.current = key;
            if (
              rect.top < pane.top ||
              rect.bottom > pane.bottom ||
              rect.left < pane.left ||
              rect.right > pane.right
            ) {
              cancel();
              centerHit(current, view);
            }
          })
        : undefined;
    return () => {
      if (update !== undefined) cancelAnimationFrame(update);
      if (frame !== undefined) cancelAnimationFrame(frame);
      row?.removeAttribute("data-precise");
      if (supported) {
        CSS.highlights.delete("transcript-current");
        CSS.highlights.delete("transcript-results");
      }
    };
  });
  return source === hit ? source : undefined;
}

export function useReadingBookmark(
  questions: Questions | undefined,
  scroll: RefObject<HTMLDivElement | null>,
  virtual: ReturnType<typeof useTranscriptVirtualizer>,
  mode: TranscriptMode,
  reset: () => void,
) {
  const focus = useRef<string>(null);
  useImperativeHandle(questions?.bookmark, () => () => {
    const restore = virtual.bookmark();
    const index = scroll.current?.querySelector("[data-reply]:focus")?.closest<HTMLElement>("[data-index]")
      ?.dataset.index;
    const id = index === undefined ? null : (virtual.entries[Number(index)]?.id ?? null);
    return () => {
      focus.current = id;
      reset();
      restore();
    };
  });
  useLayoutEffect(() => {
    if (!focus.current || mode !== "mine") return;
    const index = virtual.entries.findIndex((item) => item.id === focus.current);
    const target = scroll.current?.querySelector<HTMLButtonElement>(
      '[data-index="' + index + '"] [data-reply]',
    );
    if (target) {
      focus.current = null;
      target.focus({ preventScroll: true });
    }
  });
}
