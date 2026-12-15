import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ChatEntry } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { Icon } from "../../../shared/Icon";
import { PaneClose } from "../../../shared/PaneClose";
import { useShortcut } from "../../../shared/keyboard";
import { SearchField } from "../../../shared/SearchField";
import type { ConversationSource } from "../../../shared/places";
import { messages } from "./messages";

import type { Occurrence, Questions } from "./reading";

export function findMessages(entries: ChatEntry[], input: string): Occurrence[] {
  const query = input.trim();
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu");
  const hits: Occurrence[] = [];
  for (const entry of entries) {
    if (entry.kind !== "user" && entry.kind !== "assistant") continue;
    const start = hits.length;
    for (const match of entry.text.matchAll(pattern)) {
      hits.push({
        id: entry.id,
        ordinal: hits.length - start,
        total: 0,
        offset: match.index,
        text: entry.text,
      });
    }
    for (let i = start; i < hits.length; i++) hits[i]!.total = hits.length - start;
  }
  return hits;
}

export function useConversationFind(
  pane: RefObject<HTMLElement | null>,
  entries: ChatEntry[],
  questions: Questions,
  navigation?: ConversationSource,
) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [selected, setSelected] = useState<Occurrence>();
  const restore = useRef<() => void>(null);
  const [findRevision, setFindRevision] = useState(0);
  const [origin, setOrigin] = useState(navigation);
  // A result click starts a new navigation; an earlier in-pane find must not win its scroll target.
  if (origin !== navigation) {
    setOrigin(navigation);
    setOpen(false);
    setInput("");
    setSelected(undefined);
  }
  const field = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement>(null);
  const matches = useMemo(() => findMessages(entries, input), [entries, input]);
  const position = Math.max(
    0,
    selected ? matches.findIndex((m) => m.id === selected.id && m.ordinal === selected.ordinal) : 0,
  );
  const show = () => {
    if (open) {
      field.current?.focus({ preventScroll: true });
      field.current?.select();
    } else {
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const back = questions.bookmark.current?.();
      restore.current = () => {
        questions.restoreView();
        back?.();
      };
      setOpen(true);
    }
  };
  const close = () => {
    setOpen(false);
    setInput("");
    setSelected(undefined);
  };
  // Find opens from anywhere on the page, the composer included, while the pane shows and no
  // dialog covers it.
  useShortcut({ key: "f", command: true }, (event) => {
    if (event.shiftKey || !pane.current?.getClientRects().length) return;
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    show();
  });
  useEffect(() => {
    if (open) field.current?.focus({ preventScroll: true });
    else {
      if (document.activeElement === document.body) previousFocus.current?.focus({ preventScroll: true });
      previousFocus.current = null;
    }
  }, [open]);
  const step = (direction: number) => {
    if (matches.length > 0) {
      setSelected(matches[(position + direction + matches.length) % matches.length]);
      setFindRevision((revision) => revision + 1);
    }
    field.current?.focus({ preventScroll: true });
  };
  return {
    open,
    input,
    field,
    position,
    count: matches.length,
    hit: matches[position],
    match: matches[position]?.id,
    back: () => {
      close();
      restore.current?.();
    },
    findRevision,
    show,
    close,
    leave: () => {
      previousFocus.current = null;
      close();
    },
    step,
    change: (value: string) => {
      setFindRevision((r) => r + 1);
      setInput(value);
      setSelected(undefined);
    },
  };
}

export function ConversationFind({ find }: { find: ReturnType<typeof useConversationFind> }) {
  const t = useMessages(messages);
  return (
    <div
      className="conversation-find"
      role="search"
      aria-label={t.find}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          if (!event.repeat) find.close();
        } else if (event.key === "Enter" && event.target === find.field.current) {
          event.preventDefault();
          find.step(event.shiftKey ? -1 : 1);
        }
      }}
    >
      <Button small variant="ghost" onClick={find.back}>
        {t.findBack}
      </Button>
      <SearchField small label={t.find} value={find.input} onChange={find.change} inputRef={find.field} />
      {find.input.trim() && (
        <span className="conversation-find-count" role="status">
          {find.count ? t.matchCount(find.position + 1, find.count) : t.noMatches}
        </span>
      )}
      <Button
        small
        variant="ghost"
        data-icon-only=""
        aria-label={t.findPrevious}
        title={t.findPrevious}
        disabled={find.count < 2}
        onClick={() => find.step(-1)}
      >
        <Icon size={12}>
          <path d="m6 15 6-6 6 6" />
        </Icon>
      </Button>
      <Button
        small
        variant="ghost"
        data-icon-only=""
        aria-label={t.findNext}
        title={t.findNext}
        disabled={find.count < 2}
        onClick={() => find.step(1)}
      >
        <Icon size={12}>
          <path d="m6 9 6 6 6-6" />
        </Icon>
      </Button>
      <PaneClose label={t.findClose} onClose={find.close} />
    </div>
  );
}
