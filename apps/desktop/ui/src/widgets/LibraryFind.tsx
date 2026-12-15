import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { defineMessages, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { PaneClose } from "../shared/PaneClose";
import { SearchField } from "../shared/SearchField";
import { useShortcut } from "../shared/keyboard";
import { centerHit, libraryMatches, previewBlocks, revealHit, type LibraryHit } from "./library-matches";
import { LibraryResults } from "./LibraryResults";
import { findOrigin } from "./library-resume";
import "./LibraryFind.css";

const messages = defineMessages(
  {
    back: "回到查找前",
    find: "在正文中查找",
    previous: "上一处",
    next: "下一处",
    close: "关闭查找",
    none: "无匹配结果",
  },
  {
    back: "Back to reading",
    find: "Find in document",
    previous: "Previous match",
    next: "Next match",
    close: "Close find",
    none: "No matches",
  },
);

type Viewport = RefObject<HTMLDivElement | null>;
export function useLibraryFind(scroll: Viewport) {
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const previous = useRef<HTMLElement>(null);
  const origin = useRef<ReturnType<typeof findOrigin> | null>(null);
  const returning = useRef(false);
  useLayoutEffect(() => {
    if (open || !origin.current) return;
    if (returning.current) origin.current.restore();
    origin.current = null;
    returning.current = false;
    previous.current?.focus({ preventScroll: true });
    previous.current = null;
    scroll.current?.dispatchEvent(new Event("scroll"));
  }, [open, scroll]);
  function show() {
    if (open) {
      field.current?.focus();
      field.current?.select();
      return;
    }
    if (!scroll.current) return;
    origin.current = findOrigin(scroll.current);
    previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
  }
  useShortcut({ key: "f", command: true }, (event) => {
    if (
      event.shiftKey ||
      !scroll.current ||
      !scroll.current.getClientRects().length ||
      scroll.current.closest("[inert]") ||
      document.querySelector("dialog[open], [role='menu']")
    )
      return;
    event.preventDefault();
    show();
  });
  function close() {
    setOpen(false);
  }
  return {
    open,
    origin,
    field,
    show,
    close,
    back: () => {
      returning.current = true;
      close();
    },
  };
}

export function LibraryFind({
  scroll,
  find,
  rail,
  agentName,
  compact,
}: {
  agentName?: string;
  compact?: boolean;
  rail: HTMLDivElement | null;
  scroll: Viewport;
  find: ReturnType<typeof useLibraryFind>;
}) {
  const t = useMessages(messages);
  const [input, setInput] = useState("");
  const [index, setIndex] = useState(0);
  const [hits, setHits] = useState<LibraryHit[]>([]);
  const count = hits.length;
  const term = input.trim();
  useLayoutEffect(() => {
    const view = scroll.current;
    if (!view || !term) return;
    const locate = () => {
      const matches = libraryMatches(view, term, compact ? previewBlocks : undefined);
      setHits(matches);
      setIndex((i) => Math.min(i, Math.max(0, matches.length - 1)));
      if (typeof Highlight !== "undefined" && CSS.highlights) {
        const all = new Highlight();
        for (const { range } of matches) all.add(range);
        CSS.highlights.set("library-results", all);
      }
    };
    locate();
    const observer = new MutationObserver(locate);
    observer.observe(view, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      if (typeof CSS !== "undefined") CSS.highlights?.delete("library-results");
    };
  }, [scroll, term, compact]);
  useLayoutEffect(() => {
    const view = scroll.current;
    if (view && hits[index]) return revealHit(hits[index], view);
  }, [scroll, hits, index]);
  function step(delta: number) {
    if (count) setIndex((index + delta + count) % count);
    find.field.current?.focus();
  }
  return (
    <div
      className="library-find"
      data-compact={compact || undefined}
      role="search"
      aria-label={t.find}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          const popup = event.currentTarget.querySelector<HTMLElement>("[popover]");
          if (popup?.getClientRects().length) {
            popup.hidePopover();
            find.field.current?.focus({ preventScroll: true });
            return;
          }
          find.close();
        }
        if (event.key === "Enter" && event.target === find.field.current) {
          event.preventDefault();
          step(event.shiftKey ? -1 : 1);
        }
      }}
    >
      <Button
        small
        variant="ghost"
        aria-label={t.back}
        onClick={find.back}
        icon={
          <Icon size={14}>
            <path d="M9 5 4 10l5 5 M4 10h10a6 6 0 0 1 6 6v3" />
          </Icon>
        }
      >
        <span>{t.back}</span>
      </Button>
      <SearchField
        small
        autoFocus
        label={t.find}
        inputRef={find.field}
        value={input}
        onChange={(value) => {
          setIndex(0);
          if (value.trim() !== term) setHits([]);
          setInput(value);
        }}
      />
      {term &&
        (count ? (
          <LibraryResults
            rail={rail}
            agentName={agentName}
            hits={hits}
            index={index}
            select={(i) => {
              if (i === index && scroll.current) centerHit(hits[i]!, scroll.current);
              setIndex(i);
              find.field.current?.focus({ preventScroll: true });
            }}
          />
        ) : (
          <span role="status">{t.none}</span>
        ))}
      <Button
        small
        variant="ghost"
        data-icon-only=""
        aria-label={t.previous}
        disabled={!term || count < 2}
        onClick={() => step(-1)}
      >
        <Icon size={12}>
          <path d="m6 15 6-6 6 6" />
        </Icon>
      </Button>
      <Button
        small
        variant="ghost"
        data-icon-only=""
        aria-label={t.next}
        disabled={!term || count < 2}
        onClick={() => step(1)}
      >
        <Icon size={12}>
          <path d="m6 9 6 6 6-6" />
        </Icon>
      </Button>
      <PaneClose label={t.close} onClose={find.close} />
    </div>
  );
}
