import { useState } from "react";

import { useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { Icon } from "../../../shared/Icon";
import { useShownWait } from "../../../shared/pending";
import { Spinner } from "../../../shared/Spinner";
import { Tooltip } from "../../../shared/Tooltip";
import { messages } from "./messages";

/** All message bodies keep the same copy action and completion announcement. */
export function EntryCopyButton({ copied, copy }: { copied: boolean; copy: () => Promise<void> }) {
  const t = useMessages(messages);
  // The button stays enabled and focused while a copy runs: a click while a streaming body changes
  // copies the newer revision, and the reader reports only the latest copy's result.
  const [copying, setCopying] = useState(0);
  // The check mark of a finished copy replaces a spinner still in its minimum time.
  const spinning = useShownWait(copying > 0) && (copying > 0 || !copied);
  const start = () => {
    setCopying((count) => count + 1);
    void copy().finally(() => setCopying((count) => count - 1));
  };
  return (
    <>
      <Tooltip hint className="message-copy" content={copied ? t.copied : t.copy}>
        {() => (
          <Button
            small
            variant="ghost"
            data-icon-only=""
            data-entry-copy=""
            aria-label={t.copy}
            aria-busy={copying > 0 || undefined}
            onClick={start}
          >
            {spinning ? (
              <Spinner />
            ) : (
              <Icon>
                {copied ? (
                  <path d="m5 12 4 4L19 6" />
                ) : (
                  <>
                    <rect x="8" y="8" width="12" height="12" rx="2" />
                    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
                  </>
                )}
              </Icon>
            )}
          </Button>
        )}
      </Tooltip>
      <span className="visually-hidden" role="status">
        {copied ? t.copied : ""}
      </span>
    </>
  );
}
