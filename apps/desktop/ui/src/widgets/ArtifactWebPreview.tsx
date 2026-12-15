import { useEffect, useMemo, useRef, useState } from "react";

import { useMessages } from "../lib/i18n";
import { SegmentedControl } from "../shared/SegmentedControl";
import { FileTextPreview } from "./FileTextPreview";
import { previewMessages } from "./artifactPreviewMessages";
import { htmlReferences, type HtmlReferenceKind, type HtmlReferences } from "./htmlReferences";

const KINDS: HtmlReferenceKind[] = ["image", "style", "script", "frame"];
/** How many addresses of one kind the note names; the source view has the rest. */
const NAMED = 3;

/**
 * A local web page, drawn in a frame or shown as its source. The frame is sandboxed without
 * scripts or an origin of its own, so the page can neither run code nor reach Catch, and the app's
 * security policy keeps it from loading what it refers to. The note above it names what was left
 * out, read from the page's text, so a broken picture or a blank page is not taken for a file that
 * could not be read.
 */
export function ArtifactWebPreview({
  path,
  text,
  title,
  fromArtifacts,
}: {
  path: string;
  text: string;
  title: string;
  fromArtifacts: boolean;
}) {
  const t = useMessages(previewMessages);
  const [view, setView] = useState<"page" | "source">("page");
  const references = useMemo(() => htmlReferences(text), [text]);
  return (
    <div className="preview-web-view" data-source={view === "source" || undefined}>
      <SegmentedControl
        size="small"
        label={t.webView}
        value={view}
        onChange={setView}
        options={[
          { value: "page", label: t.webPage },
          { value: "source", label: t.webSource },
        ]}
      />
      {view === "source" ? (
        <FileTextPreview path={path} text={text} wrap />
      ) : (
        <>
          <WebNote references={references} />
          {!references.blank && (
            <WebFrame text={text} address={`file://${path}`} title={title} fromArtifacts={fromArtifacts} />
          )}
        </>
      )}
    </div>
  );
}

function WebNote({ references }: { references: HtmlReferences }) {
  const t = useMessages(previewMessages);
  const items = (["external", "local"] as const).flatMap((place) =>
    KINDS.filter((kind) => references[place][kind].length > 0).map((kind) => {
      const urls = references[place][kind];
      return (
        <li key={`${place}-${kind}`}>
          {t.webReferences(place, kind, urls.length)}
          {urls.slice(0, NAMED).map((url) => (
            <code key={url} title={url}>
              {url}
            </code>
          ))}
          {urls.length > NAMED && <span>{t.webMore(urls.length - NAMED)}</span>}
        </li>
      );
    }),
  );
  if (references.inlineScripts > 0)
    items.push(<li key="scripts">{t.webInlineScripts(references.inlineScripts)}</li>);
  if (references.handlers.length > 0) {
    items.push(
      <li key="handlers">
        {t.webHandlers}
        {references.handlers.slice(0, NAMED).map((name) => (
          <code key={name}>{name}</code>
        ))}
      </li>,
    );
  }
  return (
    <section className="preview-web-note" aria-label={t.webNoteLabel}>
      <p>{items.length > 0 ? t.webLeftOut : references.blank ? t.webBlank : t.webStatic}</p>
      {items.length > 0 && <ul>{items}</ul>}
      {references.blank && items.length > 0 && <p>{t.webBlank}</p>}
    </section>
  );
}

function WebFrame({
  text,
  address,
  title,
  fromArtifacts,
}: {
  text: string;
  address: string;
  title: string;
  fromArtifacts: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!fromArtifacts) return;
    let afterBlur = 0;
    const returnFrameFocus = () => {
      // A click in the sandbox can take focus. Restore it after the browser updates activeElement
      // so Escape reaches the artifacts page, while the iframe still receives scroll input.
      cancelAnimationFrame(afterBlur);
      afterBlur = requestAnimationFrame(() => {
        if (document.hasFocus() && document.activeElement === frame.current) {
          container.current?.focus({ preventScroll: true });
        }
      });
    };
    window.addEventListener("blur", returnFrameFocus);
    return () => {
      window.removeEventListener("blur", returnFrameFocus);
      cancelAnimationFrame(afterBlur);
    };
  }, [fromArtifacts]);
  return (
    <div className="preview-web" ref={container} tabIndex={fromArtifacts ? -1 : undefined}>
      <div className="preview-web-bar" aria-hidden="true">
        <span />
        <span />
        <span />
        <span className="preview-web-address">{address}</span>
      </div>
      <iframe ref={frame} title={title} sandbox="" srcDoc={text} tabIndex={fromArtifacts ? -1 : undefined} />
    </div>
  );
}
