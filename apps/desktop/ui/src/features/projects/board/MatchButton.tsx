import {
  useEffect,
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { ConversationMatches } from "../../../api";
import { defineMessages, useLocale, useMessages } from "../../../lib/i18n";
import { formatMessageTime } from "../../../lib/messageTime";
import { Highlighted } from "../../../shared/Highlighted";
import "./MatchButton.css";

const messages = defineMessages(
  { said: "你说过的话", open: "回车查看原文", click: "点击对话查看原文" },
  {
    said: "What you said",
    open: "Press Enter to view the original",
    click: "Click the conversation to view the original",
  },
);
type Preview = NonNullable<ConversationMatches["preview"]>;
const Active = createContext<{
  hovered: string | null;
  setHovered: React.Dispatch<React.SetStateAction<string | null>>;
} | null>(null);

/** A pointer over another result temporarily takes precedence over the focused row. */
export function MatchRows({ children }: { children: ReactNode }) {
  const [hovered, setHovered] = useState<string | null>(null);
  return <Active.Provider value={{ hovered, setHovered }}>{children}</Active.Provider>;
}

export function MatchButton({
  preview,
  now,
  title,
  onClick,
  children,
}: {
  preview?: Preview;
  now: Date;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  const active = useContext(Active);
  const [focused, setFocused] = useState(false);
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const setHovered = active?.setHovered;
  const hasPreview = !!preview;
  useEffect(() => {
    if (!hasPreview || !setHovered) return;
    return () => setHovered((current) => (current === id ? null : current));
  }, [setHovered, id, hasPreview]);
  const show = preview && (active?.hovered ? active.hovered === id : focused);
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className="tree-name"
        title={preview ? undefined : title}
        aria-describedby={show ? id : undefined}
        onMouseEnter={() => {
          if (preview) active?.setHovered(id);
        }}
        onMouseLeave={() => active?.setHovered(null)}
        onFocus={(event) => setFocused(event.currentTarget.matches(":focus-visible"))}
        onBlur={() => setFocused(false)}
        onClick={() => {
          setFocused(false);
          active?.setHovered(null);
          onClick();
        }}
      >
        {children}
      </button>
      {show && <MatchCard keyboard={focused} id={id} preview={preview} anchor={anchor} now={now} />}
    </>
  );
}

function MatchCard({
  keyboard,
  id,
  preview,
  anchor,
  now,
}: {
  keyboard: boolean;
  id: string;
  preview: Preview;
  anchor: { current: HTMLButtonElement | null };
  now: Date;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const locale = useLocale();
  const t = useMessages(messages);
  // A portal keeps the last row's card out of the scrollable timeline's clipping box.
  useLayoutEffect(() => {
    const el = ref.current;
    const row = anchor.current;
    if (!el || !row) return;
    const list = row.closest(".tree-rows");
    const update = () => {
      const r = row.getBoundingClientRect();
      const box = list?.getBoundingClientRect();
      el.hidden = !!box && (r.bottom <= box.top || r.top >= box.bottom);
      el.style.left = Math.max(0, Math.min(r.left, window.innerWidth - el.offsetWidth)) + "px";
      const below = window.innerHeight - r.bottom;
      const above = below < el.offsetHeight && r.top > below;
      el.style.top = (above ? r.top - el.offsetHeight : r.bottom) + "px";
    };
    update();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resize?.observe(row);
    resize?.observe(el);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      resize?.disconnect();
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [anchor]);
  return createPortal(
    <div role="tooltip" id={id} ref={ref} className="project-match-card">
      <div>
        {t.said}
        {preview.at !== null && ` · ${formatMessageTime(preview.at, locale, now)}`}
      </div>
      <div className="project-match-text">
        <Highlighted text={preview.snippet} ranges={preview.highlights} />
      </div>
      <div>{keyboard ? t.open : t.click}</div>
    </div>,
    document.body,
  );
}
