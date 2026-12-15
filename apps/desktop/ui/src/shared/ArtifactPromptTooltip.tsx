import type { ReactNode } from "react";

import { defineMessages, useMessages } from "../lib/i18n";
import { MarkdownContent, useMarkdownDescription } from "./MarkdownContent";
import { projectColor } from "./projectColors";
import { Tooltip, type TooltipHover } from "./Tooltip";
import "./ArtifactPromptTooltip.css";

const messages = defineMessages(
  { lastSaid: "最后一次改它时，你说的" },
  { lastSaid: "What you said when it last changed" },
);

export function ArtifactPromptTooltip({
  prompt,
  color,
  className,
  writtenAt,
  hoverOnChild,
  children,
}: {
  prompt: string | null;
  color: string | null;
  className: string;
  writtenAt?: string;
  hoverOnChild?: boolean;
  children: (describedBy?: string, hover?: TooltipHover) => ReactNode;
}) {
  const t = useMessages(messages);
  const description = useMarkdownDescription(prompt);
  if (prompt === null) return children();
  const label = (
    <span className="tooltip-label">{writtenAt ? `${t.lastSaid} · ${writtenAt}` : t.lastSaid}</span>
  );
  return (
    <Tooltip
      className={className}
      hoverOnChild={hoverOnChild}
      hiddenContent={
        <>
          {label}
          {description}
        </>
      }
      content={
        <>
          {label}
          <div className="artifact-said" data-project-color={projectColor(color) ?? "none"}>
            <MarkdownContent text={prompt} preview preserveSource />
          </div>
        </>
      }
    >
      {children}
    </Tooltip>
  );
}
