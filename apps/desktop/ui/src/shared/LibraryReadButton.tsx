import type { MouseEventHandler } from "react";
import { defineMessages, useMessages } from "../lib/i18n";
import { Button } from "./Button";
import { BookOpenTextIcon } from "./Icon";
import { Tooltip } from "./Tooltip";

const messages = defineMessages(
  { read: "阅读会话库", today: "阅读今天的对话" },
  { read: "Read conversation library", today: "Read today's conversations" },
);

export function LibraryReadButton({
  onClick,
  scope,
  pending = false,
}: {
  onClick: MouseEventHandler<HTMLButtonElement>;
  scope: string;
  pending?: boolean;
}) {
  const t = useMessages(messages);
  const label = scope === "home" ? t.today : t.read;
  return (
    <Tooltip hint align="end" content={label}>
      {(describedBy) => (
        <Button
          small
          variant={scope === "settings" ? "secondary" : "ghost"}
          data-icon-only={scope === "settings" ? undefined : ""}
          data-library-entry={scope}
          aria-label={label}
          aria-describedby={describedBy}
          icon={<BookOpenTextIcon />}
          pending={pending}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            onClick(event);
          }}
        >
          {scope === "settings" ? label : null}
        </Button>
      )}
    </Tooltip>
  );
}
