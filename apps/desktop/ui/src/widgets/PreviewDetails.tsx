import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Artifact } from "../api";
import { useCalendarDay } from "../lib/calendarDay";
import { useLocale, useMessages } from "../lib/i18n";
import { formatMessageTime } from "../lib/messageTime";
import { useAgentName } from "./agents";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { useShortcut } from "../shared/keyboard";
import { previewMessages } from "./artifactPreviewMessages";

export function PreviewDetails({
  artifact,
  children,
}: {
  artifact: Pick<Artifact, "agent" | "written_at">;
  children: ReactNode;
}) {
  const t = useMessages(previewMessages);
  const locale = useLocale();
  const now = useCalendarDay();
  const name = useAgentName();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  const id = useId();
  useShortcut(
    { key: "Escape" },
    open
      ? (event) => {
          event.preventDefault();
          setOpen(false);
          root.current?.querySelector("button")?.focus();
        }
      : null,
    "document",
  );
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  return (
    <div ref={root}>
      <Button
        small
        data-icon-only=""
        variant="ghost"
        aria-controls={id}
        aria-expanded={open}
        aria-label={t.details}
        title={t.details}
        onClick={() => setOpen(!open)}
      >
        <Icon size={14}>
          <circle cx="5" cy="12" r="1" />
          <circle cx="12" cy="12" r="1" />
          <circle cx="19" cy="12" r="1" />
        </Icon>
      </Button>
      <div id={id} className="preview-details" hidden={!open}>
        <span>
          {name(artifact.agent)}
          {artifact.written_at !== null && <> · {formatMessageTime(artifact.written_at, locale, now)}</>}
        </span>
        {children}
      </div>
    </div>
  );
}
