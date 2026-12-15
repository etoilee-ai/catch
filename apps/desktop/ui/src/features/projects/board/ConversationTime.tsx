import { useCalendarDay } from "../../../lib/calendarDay";
import { defineMessages, useLocale } from "../../../lib/i18n";
import { formatConversationRange } from "../../../lib/messageTime";
import { Icon } from "../../../shared/Icon";
import { Tooltip } from "../../../shared/Tooltip";
import "./ConversationTime.css";

const messages = defineMessages(
  { label: "会话时间和消息数" },
  { label: "Conversation time and message count" },
);

export function ConversationTime({ from, to, count }: { from: number; to: number; count: string }) {
  const locale = useLocale();
  const now = useCalendarDay();
  return (
    <Tooltip
      className="conversation-time"
      dismissOnEscape
      content={
        <>
          <div>{formatConversationRange(from, to, locale, now)}</div>
          <div>{count}</div>
        </>
      }
    >
      {(describedBy) => (
        <span
          data-conversation-time
          role="img"
          tabIndex={0}
          aria-label={messages[locale].label}
          aria-describedby={describedBy}
        >
          <Icon size={13}>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </Icon>
        </span>
      )}
    </Tooltip>
  );
}
