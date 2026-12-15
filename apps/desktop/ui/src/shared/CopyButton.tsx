import { useState, type ReactNode } from "react";

import { defineMessages, useMessages } from "../lib/i18n";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { usePendingAction } from "./pending";
import { Tooltip } from "./Tooltip";
import "./CopyButton.css";

const messages = defineMessages(
  { copied: "已复制", failed: "未能复制，请重试。" },
  { copied: "Copied", failed: "Couldn't copy. Try again." },
);

/** A local copy action: callers supply the text and clipboard IO, without fetching in shared. */
export function CopyButton({
  text,
  label,
  onCopy,
  renderFailure,
  showLabel = false,
  disabled = false,
  showFeedback = true,
}: {
  /** A compact visible label can share a more specific accessible name and tooltip. */
  showLabel?: boolean | string;
  disabled?: boolean;
  /** Only the most recently selected item in a group should show a result. */
  showFeedback?: boolean;
  text: string;
  /** Name the copied object, including its installation method when several commands are shown. */
  label: string;
  onCopy: (text: string) => Promise<unknown>;
  /** A caller can keep its reason and technical details beside the failed copy. */
  renderFailure?: (error: unknown) => ReactNode;
}) {
  const t = useMessages(messages);
  const [result, setResult] = useState<
    { text: string; kind: "copied" } | { text: string; kind: "failed"; error: unknown } | null
  >(null);
  const copied = showFeedback && result?.text === text && result.kind === "copied";
  const failed = showFeedback && result?.text === text && result.kind === "failed";
  const action = usePendingAction(async () => {
    setResult(null);
    try {
      // Clipboard IO begins inside the activation gesture, before any asynchronous preparation.
      await onCopy(text);
      setResult({ text, kind: "copied" });
    } catch (error) {
      setResult({ text, kind: "failed", error });
    }
  });
  return (
    <div className="copy-control">
      <Tooltip hint placement="above" align="end" content={label}>
        {(describedBy) => (
          <Button
            small
            variant="ghost"
            data-icon-only={copied || showLabel ? undefined : ""}
            aria-label={label}
            aria-describedby={describedBy}
            disabled={disabled}
            pending={action.pending}
            onClick={action.start}
            icon={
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
            }
          >
            {copied ? t.copied : showLabel === true ? label : showLabel}
          </Button>
        )}
      </Tooltip>
      <span className="visually-hidden" role="status">
        {copied ? t.copied : ""}
      </span>
      {failed && (
        <div className="copy-control-error" role="alert">
          {renderFailure && result?.kind === "failed" ? renderFailure(result.error) : t.failed}
        </div>
      )}
    </div>
  );
}
