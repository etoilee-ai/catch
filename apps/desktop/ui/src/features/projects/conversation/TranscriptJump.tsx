import type { RefObject } from "react";
import { useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { Icon } from "../../../shared/Icon";
import { Tooltip } from "../../../shared/Tooltip";
import { messages } from "./messages";

export function TranscriptJump({
  scroll,
  jump,
}: {
  scroll: RefObject<HTMLDivElement | null>;
  jump: () => void;
}) {
  const t = useMessages(messages);
  return (
    <Tooltip hint placement="above" className="transcript-jump" content={t.jumpToLatest}>
      {() => (
        // WKWebView can skip buttons without an explicit tabIndex.
        <Button
          tabIndex={0}
          aria-label={t.jumpToLatest}
          onClick={() => {
            scroll.current?.focus({ preventScroll: true });
            jump();
          }}
        >
          <Icon stroke={2}>
            <path d="M12 5v14m-6-6 6 6 6-6" />
          </Icon>
        </Button>
      )}
    </Tooltip>
  );
}
