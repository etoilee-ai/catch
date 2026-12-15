import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { defineMessages, useMessages } from "../lib/i18n";

import { Button } from "../shared/Button";
import { ListIcon } from "../shared/Icon";
const messages = defineMessages(
  {
    title: "本页目录",
    turns: "会话目录",
    toggle: "切换会话目录",
    count: (n: number) => n + " 轮",
    turn: (n: number) => "第 " + n + " 轮",
  },
  {
    title: "On this page",
    turns: "Conversation outline",
    toggle: "Toggle conversation outline",
    count: (n: number) => n + " turns",
    turn: (n: number) => "Turn " + n,
  },
);
const small = "(max-width: 1000px)";
function subscribeWidth(change: () => void) {
  const media = window.matchMedia(small);
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}
const compact = () => window.matchMedia(small).matches;
type Heading = { key: number; element: HTMLElement; label: string; level: number; turn?: number };

/** The rendered Markdown is external DOM: code and date formatting can settle after its first render. */
function outlineStore() {
  // Keep React keys independent of Markdown anchors and footnote descriptions.
  const keys = new WeakMap<HTMLElement, number>();
  let nextKey = 0;
  let clicked: { element: HTMLElement; top: number } | undefined;
  let notify: (() => void) | undefined;
  let snapshot: { headings: Heading[]; active: number } = { headings: [], active: 0 };
  return {
    getSnapshot: () => snapshot,
    select(index: number, top: number) {
      const row = snapshot.headings[index];
      if (!row) return;
      clicked = { element: row.element, top };
      snapshot = { ...snapshot, active: index };
      notify?.();
    },
    subscribe(root: HTMLDivElement | null, changed: () => void) {
      if (!root) return () => {};
      notify = changed;
      const updateActive = () => {
        if (
          clicked &&
          clicked.top === root.scrollTop &&
          clicked.element.getClientRects().length &&
          snapshot.headings[snapshot.active]?.element === clicked.element
        )
          return;
        clicked = undefined;
        const top = root.getBoundingClientRect().top;
        let active = -1;
        let lastVisible = -1;
        snapshot.headings.forEach(({ element }, index) => {
          if (!element.getClientRects().length) return;
          lastVisible = index;
          if (active === -1 || element.getBoundingClientRect().top <= top + 80) active = index;
        });
        // The final section may be too short to reach the top of the scroll viewport.
        if (
          !snapshot.headings[lastVisible]?.turn &&
          root.scrollHeight > root.clientHeight &&
          root.scrollHeight - root.scrollTop - root.clientHeight <= 2
        )
          active = lastVisible;
        if (active !== snapshot.active) {
          snapshot = { ...snapshot, active };
          changed();
        }
      };
      const updateHeadings = () => {
        const generated = root.querySelector(".library-document") !== null;
        const title = root.querySelector(".library-intro h1");
        const turns = root.querySelectorAll('.library-message-group[data-role="user"]').length;
        const selector = ".library-markdown :is(h1,h2,h3,h4,h5,h6)";
        const rows = Array.from(
          root.querySelectorAll<HTMLElement>(
            turns >= 2 ? selector + ', .library-message-group[data-role="user"]' : selector,
          ),
        ).filter((element) => element !== title && !element.closest("[data-footnotes]"));
        if (!generated && rows[0]?.tagName === "H1") rows.shift();
        let turn = 0;
        const headings = rows.map((element) => {
          let key = keys.get(element);
          if (key === undefined) {
            key = nextKey++;
            keys.set(element, key);
          }
          if (element.dataset.role === "user") {
            const body = element.querySelector(".library-markdown");
            const copy = body?.querySelector("[data-code-tools]")
              ? (body.cloneNode(true) as HTMLElement)
              : undefined;
            copy?.querySelectorAll("[data-code-tools]").forEach((tool) => tool.remove());
            const text = (copy?.textContent ?? body?.textContent ?? "").trim().replace(/\s+/gu, " ");
            const short = Array.from(text.slice(0, 140)).slice(0, 34).join("");
            return {
              key,
              element,
              turn: ++turn,
              label: short + (short.length < text.length ? "…" : ""),
              level: 1,
            };
          }
          const label = element.cloneNode(true) as HTMLElement;
          label.querySelectorAll("[role='tooltip']").forEach((tooltip) => tooltip.remove());
          return {
            key,
            element,
            label: label.textContent ?? "",
            level: turn && element.closest(".library-message-group") ? 3 : Number(element.tagName.slice(1)),
          };
        });
        if (
          headings.length !== snapshot.headings.length ||
          headings.some((heading, index) => {
            const previous = snapshot.headings[index];
            return heading.element !== previous?.element || heading.label !== previous.label;
          })
        ) {
          snapshot = { headings, active: 0 };
          changed();
        }
        updateActive();
      };
      const observer = new MutationObserver(updateHeadings);
      observer.observe(root, { childList: true, characterData: true, subtree: true });
      root.addEventListener("toggle", updateActive, true);
      root.addEventListener("scroll", updateActive, { passive: true });
      updateHeadings();
      return () => {
        notify = undefined;
        observer.disconnect();
        root.removeEventListener("toggle", updateActive, true);
        root.removeEventListener("scroll", updateActive);
      };
    },
  };
}

export function useLibraryOutline(scroll: RefObject<HTMLDivElement | null>, ready: boolean) {
  const t = useMessages(messages);
  const [store] = useState(outlineStore);
  const subscribe = useCallback(
    (changed: () => void) => store.subscribe(ready ? scroll.current : null, changed),
    [scroll, store, ready],
  );
  const { headings, active } = useSyncExternalStore(subscribe, store.getSnapshot);
  const narrow = useSyncExternalStore(subscribeWidth, compact);
  const [choice, setChoice] = useState<{ narrow: boolean; open: boolean }>();
  const count = headings.filter((row) => row.turn).length;
  const show =
    choice?.narrow === narrow ? choice.open : !narrow && (count >= 4 || headings.length - count >= 2);
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!show || active < 0) return;
    const row = nav.current?.querySelectorAll("button")[active];
    if (row && nav.current) {
      const bounds = nav.current.getBoundingClientRect(),
        item = row.getBoundingClientRect();
      if (item.top < bounds.top || item.bottom > bounds.bottom)
        nav.current.scrollTop += item.top - bounds.top - bounds.height / 2;
    }
  }, [active, show]);
  if (!ready || headings.length < 2) return {};
  const close = () => {
    trigger.current?.querySelector("button")?.focus({ preventScroll: true });
    setChoice({ narrow, open: false });
  };
  const toggle = (
    <div ref={trigger}>
      <Button
        small
        data-icon-only=""
        variant="ghost"
        aria-label={t.toggle}
        aria-expanded={show}
        onClick={() => setChoice({ narrow, open: !show })}
      >
        <ListIcon />
      </Button>
    </div>
  );
  function jump(index: number) {
    const element = headings[index]?.element;
    if (!element || !scroll.current) return;
    const details = element.closest("details");
    if (details) details.open = true;
    element.scrollIntoView({ block: "start" });
    store.select(index, scroll.current.scrollTop);
  }
  const turns = headings.flatMap((row, index) => (row.turn ? [index] : []));
  const current = Math.max(0, turns.filter((index) => index <= active).length - 1);
  const title = count ? t.turns : t.title;
  const outline = show && (
    <nav
      ref={nav}
      className="library-outline"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      }}
    >
      <strong>
        {title}
        {count > 0 && <span>{t.count(count)}</span>}
      </strong>
      {headings.map(({ key, label, level, turn }, index) => (
        <button
          key={key}
          data-level={level}
          aria-current={active === index ? "location" : undefined}
          onClick={() => {
            jump(index);
            if (narrow) close();
          }}
        >
          {turn && <span aria-hidden="true">{String(turn).padStart(2, "0")}</span>}
          {label || (turn ? t.turn(turn) : "")}
        </button>
      ))}
    </nav>
  );
  return {
    toggle,
    outline,
    turns: count
      ? {
          labels: turns.map((index, i) => headings[index]!.label || t.turn(i + 1)),
          current: current + 1,
          count,
          move: (delta: number) => {
            const index = turns[current + delta];
            if (index !== undefined) jump(index);
          },
        }
      : undefined,
  };
}
