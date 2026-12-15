import { useLayoutEffect, useMemo, useRef } from "react";
import { useMessages } from "../../lib/i18n";
import { messages } from "./messages";

export function promptPattern(term: string) {
  return term ? new RegExp(term.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "iu") : undefined;
}

/** Match the source, including code and link destinations omitted by the Markdown preview. */
export function PromptMatch({
  text,
  pattern,
  variant,
  expanded,
}: {
  text: string;
  pattern: RegExp;
  variant?: boolean;
  expanded: boolean;
}) {
  const t = useMessages(messages);
  const target = useRef<HTMLElement>(null);
  const hit = useMemo(() => pattern.exec(text), [pattern, text]);
  useLayoutEffect(() => {
    if (expanded && hit) target.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded, hit]);
  if (!hit) return null;
  const before = text.slice(0, hit.index);
  const after = text.slice(hit.index + hit[0].length);
  const split = !expanded && hit.index > 24;
  return (
    <div className="prompt-match" data-expanded={expanded || undefined}>
      {split && !variant && <div className="prompt-opening">{before}</div>}
      {variant && <span className="prompt-wording">{t.otherWording}</span>}
      {expanded ? (
        <>
          {before}
          <mark ref={target}>{hit[0]}</mark>
          {after}
        </>
      ) : (
        <div className="prompt-excerpt">
          <span>
            <bdi>{split ? "…" + Array.from(before.slice(-50)).slice(-18).join("") : before}</bdi>
          </span>
          <mark>{hit[0]}</mark>
          <span>{after}</span>
        </div>
      )}
    </div>
  );
}
