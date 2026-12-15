import { errorDetail } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { useAgentName } from "../../../widgets/agents";
import { attentionKey, ENDED, useAttention, useIgnoreChat } from "../../../widgets/attention";
import { useAttentionText } from "../../../widgets/attentionText";
import { useReadState } from "../../../widgets/readState";
import { Button } from "../../../shared/Button";
import type { Opened } from "../../../shared/places";
import { messages } from "../messages";
import { ProblemText } from "../../../widgets/ProblemText";

/**
 * 要处理 above the project list: the same conversations, states and rules as the home page's
 * (ADR-0007), so one opened or ignored here is gone there too.
 */
export function PendingChats({
  onOpen,
}: {
  onOpen: (chat: Extract<Opened, { kind: "conversation" }>) => void;
}) {
  const t = useMessages(messages);
  const text = useAttentionText();
  const agentName = useAgentName();
  const attention = useAttention();
  const items = attention.data ?? [];
  const { ignore, ignoring, failure } = useIgnoreChat(items);
  const unreadable = useReadState(attention).kind === "failed";
  if (items.length === 0 && !unreadable) return null;
  const heading = unreadable ? text.heading : t.pendingChats(items.length);
  return (
    <section className="pending-chats" aria-label={heading}>
      <h2>{heading}</h2>
      {unreadable && (
        <ProblemText
          className="pending-chats-problem"
          role="alert"
          detail={errorDetail(attention.error)}
          action={
            <>
              {" "}
              <Button small pending={attention.isFetching} onClick={() => attention.refetch()}>
                {t.retry}
              </Button>
            </>
          }
        >
          {text.cannotRead(attention.error)}
        </ProblemText>
      )}
      {failure !== null && (
        <ProblemText className="pending-chats-problem" role="alert" detail={errorDetail(failure.error)}>
          {text.cannotIgnore(failure.item, failure.error)}
        </ProblemText>
      )}
      <ul>
        {items.map((item) => {
          const title = text.title(item);
          const status = text.status(item.state);
          return (
            <li key={attentionKey(item)} className="pending-chat">
              <button
                className="pending-chat-open"
                type="button"
                aria-label={`${status} · ${title}`}
                title={title}
                onClick={() =>
                  onOpen({
                    kind: "conversation",
                    agent: item.agent,
                    sessionId: item.session_id,
                    ...(item.runtime_id !== null && { runtimeId: item.runtime_id }),
                  })
                }
              >
                <span className="pending-chat-title">
                  <strong>{title}</strong>
                  <span data-state={item.state.kind}>{status}</span>
                </span>
                <small>
                  {agentName(item.agent)} · {text.reason(item.state)}
                </small>
              </button>
              {ENDED.has(item.state.kind) && (
                <Button
                  small
                  variant="ghost"
                  aria-label={text.ignoreConversation(title)}
                  disabled={ignoring(item)}
                  onClick={() => ignore(item)}
                >
                  {text.ignore}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
