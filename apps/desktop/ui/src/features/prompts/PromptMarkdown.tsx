import { useLayoutEffect, useRef } from "react";

import { oneLine } from "../../lib/format";
import { MarkdownContent } from "../../shared/MarkdownContent";
import { ExternalLinkProblem, useExternalLink } from "../../widgets/ExternalLink";

export function PromptMarkdown({
  text,
  open,
  onChange,
  onExpand,
}: {
  text: string;
  open: boolean;
  onChange: (hasMore: boolean) => void;
  onExpand: () => void;
}) {
  const { openLink, problem } = useExternalLink();
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const preview = body.current?.firstElementChild;
    if (open || preview == null) return;
    const hasBlock =
      preview.querySelector("[data-folded-code], h1, h2, h3, h4, h5, h6, ul, ol, blockquote, table, hr") !==
      null;
    const hasFoldedText = oneLine(text) !== text.trimEnd();
    if (hasBlock || hasFoldedText) {
      onChange(true);
      return;
    }
    const measure = () => onChange(preview.scrollHeight > preview.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(preview);
    return () => observer.disconnect();
  }, [open, text, onChange]);

  return (
    <>
      <div
        ref={body}
        className="prompt-text"
        data-collapsed={!open || undefined}
        onFocusCapture={(event) => {
          // A keyboard user can reach a link beyond the clamped lines. Reveal it when focused.
          if (
            !open &&
            event.target.getBoundingClientRect().top >= event.currentTarget.getBoundingClientRect().bottom
          ) {
            onExpand();
          }
        }}
      >
        <MarkdownContent text={text} preview={!open} preserveSource onOpenLink={openLink} />
      </div>
      <ExternalLinkProblem className="prompt-link-problem" problem={problem} />
    </>
  );
}
