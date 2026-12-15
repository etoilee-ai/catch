import { type Project, errorDetail } from "../../api";
import { formatLastActivity } from "../../lib/format";
import { useLocale, useMessages } from "../../lib/i18n";
import { useAgentName } from "../../widgets/agents";
import { attentionKey, ENDED, useAttention, useIgnoreChat } from "../../widgets/attention";
import { useReadState } from "../../widgets/readState";
import { useAttentionText } from "../../widgets/attentionText";
import { Button } from "../../shared/Button";
import { ProjectSquare } from "../../shared/marks";
import type { Place } from "../../shared/places";
import { messages } from "./messages";
import { ProblemText } from "../../widgets/ProblemText";
import "./Attention.css";

/**
 * 要处理 (ADR-0007): the conversations Catch ran that need the user, each with its state and why.
 * It is there only while something does; a conversation run anywhere else never shows. A read
 * that failed for what the sync recovery the page shows already explains says nothing of its own.
 */
export function Attention({
  projects,
  projectLabel,
  now,
  open,
}: {
  projects: Project[];
  projectLabel: (project: Project) => string;
  now: Date;
  open: (place: Place) => void;
}) {
  const t = useMessages(messages);
  const text = useAttentionText();
  const locale = useLocale();
  const agentName = useAgentName();
  const attention = useAttention();
  const items = attention.data ?? [];
  const { ignore, ignoring, failure } = useIgnoreChat(items);
  const unreadable = useReadState(attention).kind === "failed";
  if (items.length === 0 && !unreadable) return null;

  return (
    <section className="home-attention" aria-labelledby="home-attention-title">
      <div className="home-section-head">
        <h2 id="home-attention-title" className="home-section-title">
          {text.heading}
          {items.length > 0 && (
            <>
              {" "}
              <span className="home-section-count">{items.length}</span>
            </>
          )}
        </h2>
      </div>
      {unreadable && (
        <ProblemText
          className="home-problem"
          role="alert"
          detail={errorDetail(attention.error)}
          action={<Button onClick={() => attention.refetch()}>{t.retry}</Button>}
        >
          {text.cannotRead(attention.error)}
        </ProblemText>
      )}
      {failure !== null && (
        <ProblemText className="home-problem" role="alert" detail={errorDetail(failure.error)}>
          {text.cannotIgnore(failure.item, failure.error)}
        </ProblemText>
      )}
      <ul className="home-attention-rows" aria-labelledby="home-attention-title">
        {items.map((item) => {
          const session = item.session;
          const title = text.title(item);
          const project = session && projects.find((each) => each.id === session.project_id);
          return (
            <li key={attentionKey(item)} className="home-attention-row">
              <span className="home-attention-state" data-state={item.state.kind}>
                <span className="home-attention-dot" aria-hidden="true" />
                {text.status(item.state)}
              </span>
              <span className="home-attention-main">
                <span className="home-attention-title" title={title}>
                  {title}
                </span>
                <span className="home-attention-meta">
                  {project && <ProjectSquare color={project.color} small />}
                  {[project && projectLabel(project), agentName(item.agent)].filter(Boolean).join(" · ")}
                </span>
                <span className="home-attention-reason" title={text.reason(item.state)}>
                  {text.reason(item.state)}
                </span>
              </span>
              <span className="home-number home-last">{formatLastActivity(item.at, locale, now)}</span>
              <span className="home-attention-actions">
                <Button
                  small
                  aria-label={t.openConversation(title)}
                  onClick={() =>
                    open({
                      page: "projects",
                      projectId: session?.project_id ?? null,
                      open: {
                        kind: "conversation",
                        agent: item.agent,
                        sessionId: item.session_id,
                        ...(item.runtime_id !== null && { runtimeId: item.runtime_id }),
                      },
                    })
                  }
                >
                  {t.open}
                </Button>
                {/* An agent waiting for the user or still working cannot be put aside. */}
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
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
