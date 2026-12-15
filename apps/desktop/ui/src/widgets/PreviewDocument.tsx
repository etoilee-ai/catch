import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { defineMessages, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { MarkdownContent } from "../shared/MarkdownContent";
import { LibraryFind, useLibraryFind } from "./LibraryFind";
import { previewHit, previewLocation, type BodyMatch } from "./previewLocation";
import { centerHit, markHit } from "./library-matches";

const messages = defineMessages(
  {
    chapters: "目录",
    find: "在正文中查找",
    start: "回到开头",
  },
  { chapters: "Contents", find: "Find in document", start: "Back to top" },
);

// Keep positions only in the current window. Paths and document text never enter preferences.
const positions = new Map<string, number>();

export function PreviewDocument({
  title,
  text,
  identity,
  match,
  children,
}: {
  title: string;
  text: string;
  identity: string;
  match?: BodyMatch;
  children?: ReactNode;
}) {
  const t = useMessages(messages);
  const scroll = useRef<HTMLDivElement>(null);
  const find = useLibraryFind(scroll);
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  const [long, setLong] = useState(false);
  const origin = find.origin;
  const pending = useRef<number | null>(null);
  useLayoutEffect(() => {
    const view = scroll.current;
    // Mounting the toolbar shrinks the viewport and increases the maximum legal scroll offset.
    if (!view || pending.current === null || (!long && view.scrollHeight > view.clientHeight)) return;
    view.scrollTop = pending.current;
    pending.current = null;
  });
  // Only the initial selection moves the viewport. Returning from find or a source conversation
  // restores the reader's own position, even if the preview was reattached by Activity.
  const location = useMemo(() => previewLocation(text, match), [text, match]);
  const located = useRef(false);
  useLayoutEffect(() => {
    const view = scroll.current;
    if (!view || find.open || !location || (!long && view.scrollHeight > view.clientHeight)) return;
    let clear: (() => void) | undefined;
    const locate = () => {
      clear?.();
      const hit = previewHit(view, location);
      if (!hit) return;
      if (!located.current) centerHit(hit, view);
      located.current = true;
      clear = markHit(hit, "preview-location");
    };
    locate();
    const changes = new MutationObserver(locate);
    changes.observe(view, { childList: true, characterData: true, subtree: true });
    return () => {
      changes.disconnect();
      clear?.();
    };
  }, [find.open, location, long]);
  const connect = useCallback(
    (view: HTMLDivElement | null) => {
      scroll.current = view;
      if (!view) return;
      const scan = () => {
        const first = view.querySelector<HTMLElement>(".preview-doc > h1:first-child");
        const same = first?.textContent?.trim() === title.trim() && !first?.querySelector("a,button,img");
        if (first) first.hidden = same;
        const chapters = Array.from(view.querySelectorAll<HTMLElement>(".preview-doc :is(h1,h2,h3)")).filter(
          (el) => !el.hidden && el.textContent?.trim(),
        );
        setHeadings(chapters);
      };
      scan();
      const changes = new MutationObserver(scan);
      changes.observe(view, { childList: true, characterData: true, subtree: true });
      const measure = () => setLong(view.scrollHeight > view.clientHeight);
      measure();
      const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
      if (view.firstElementChild) observer?.observe(view.firstElementChild);
      observer?.observe(view);
      pending.current = positions.get(identity) ?? 0;
      return () => {
        changes.disconnect();
        observer?.disconnect();
        scroll.current = null;
        positions.delete(identity);
        positions.set(identity, origin.current?.saved.top ?? pending.current ?? view.scrollTop);
        if (positions.size > 60) positions.delete(positions.keys().next().value!);
      };
    },
    [identity, origin, title],
  );
  return (
    <>
      {(find.open || long) && (
        <div className="preview-reading">
          {find.open ? (
            <LibraryFind scroll={scroll} find={find} rail={null} compact />
          ) : (
            <>
              {headings.length > 0 && (
                <select
                  aria-label={t.chapters}
                  value=""
                  onChange={(event) => {
                    const view = scroll.current!;
                    const target = headings[Number(event.target.value)];
                    if (target)
                      view.scrollTop +=
                        target.getBoundingClientRect().top -
                        view.getBoundingClientRect().top -
                        parseFloat(getComputedStyle(view).paddingTop);
                    else view.scrollTop = 0;
                  }}
                >
                  <option disabled value="">
                    {t.chapters}
                  </option>
                  <option value="-1">{t.start}</option>
                  {headings.map((el, i) => (
                    <option key={i} value={i}>
                      {el.textContent}
                    </option>
                  ))}
                </select>
              )}
              <Button small variant="ghost" onClick={find.show}>
                {t.find}
              </Button>
            </>
          )}
        </div>
      )}
      <div className="preview-body" ref={connect}>
        <MarkdownContent text={text} className="preview-doc" location={location} />
        {children}
      </div>
    </>
  );
}
