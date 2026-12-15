import { Fragment } from "react";
import "./LibraryProgress.css";
import "./LibraryTranscript.css";

import { defineMessages, useMessages } from "../lib/i18n";
import { localDay } from "../lib/dateTime";
import { useCalendarDay } from "../lib/calendarDay";
import { MarkdownContent } from "../shared/MarkdownContent";
import { MessageDay } from "../shared/MessageDay";
import { LibraryGroupTime, LibraryMessageBody } from "./LibraryMessage";
import { readLibraryDocument, type LibraryMessage } from "./library-document";

const labels = defineMessages(
  {
    user: "你",
    assistant: "Agent",
    progress: (n: number) => `工作过程 · ${n} 条进展`,
    empty: "这段会话没有你的发言。",
  },
  {
    user: "You",
    assistant: "Agent",
    progress: (n: number) => `Work log · ${n} ${n === 1 ? "update" : "updates"}`,
    empty: "No messages from you in this conversation.",
  },
);
export type ReadingOptions = { mode: "compact" | "full" | "user"; times: boolean };
export const defaultReading: ReadingOptions = { mode: "compact", times: false };

// Only standalone machine directives in Agent messages. Preserve user input, examples and quoted code.
const control = /^::browser-complete\{title="(?:[^"\\\n]|\\.)*"\}$/u;

export function messageGroups(entries: LibraryMessage[], mode: ReadingOptions["mode"]) {
  let previous: string | undefined;
  const groups: {
    first: number;
    turn: number;
    dayAt: number | null;
    messages: LibraryMessage[];
    logs: Map<number, LibraryMessage[]>;
  }[] = [];
  entries.forEach((message, index) => {
    if (mode === "user" && message.role !== "user") return;
    if (message.role === "assistant" && control.test(message.text.trimEnd())) return;
    const day = message.at === null ? previous : localDay(message.at);
    const startsDay = message.at !== null && day !== previous;
    const group = groups.at(-1);
    // A user's recorded input starts the next round; the document holds only its main agent.
    if (message.role === "assistant" && group?.messages[0]?.role === "assistant" && !startsDay)
      group.messages.push(message);
    else
      groups.push({
        first: index,
        turn: (group?.turn ?? 0) + (message.role === "user" ? 1 : 0),
        dayAt: startsDay ? message.at : null,
        messages: [message],
        logs: new Map(),
      });
    previous = day;
  });
  // Only a contiguous run immediately followed by an explicit answer is safe to fold.
  if (mode === "compact")
    for (const group of groups) {
      let start = 0;
      group.messages.forEach((part, index) => {
        if (part.stage === "interim") return;
        if (index > start && part.stage === "final" && part.text.trim())
          group.logs.set(start, group.messages.slice(start, index));
        start = index + 1;
      });
    }
  return groups;
}

export function LibraryDocument({
  text,
  title,
  agentName,
  options = defaultReading,
  parsed: document = readLibraryDocument(text),
  groups = document && messageGroups(document.messages, options.mode),
}: {
  text: string;
  title?: string;
  agentName?: string;
  options?: ReadingOptions;
  parsed?: ReturnType<typeof readLibraryDocument>;
  groups?: ReturnType<typeof messageGroups> | null;
}) {
  const t = useMessages(labels);
  useCalendarDay();

  if (!document || !groups) return <MarkdownContent text={text} className="library-markdown" />;
  const firstPrompt = document.messages.find((item) => item.role === "user")?.text.trim();
  // Strip only a repeated generated H1. Leave additional notes and hand-edited headings intact.
  const intro = document.intro.replace(
    /^(<!-- catch:conversation:2 -->\n\n)# ([^\n]+)\n\n/u,
    (whole: string, prefix: string, heading: string) =>
      heading === title || heading === firstPrompt ? prefix : whole,
  );
  const firstDay = groups[0]?.dayAt;
  const compact = firstDay != null && /^<!-- catch:conversation:2 -->\n\n[^\n]+ · [^\n]+\s*$/u.test(intro);
  const introduction = <MarkdownContent text={intro} className="library-markdown library-intro" />;
  return (
    <article className="library-document">
      {compact ? (
        <div className="library-byline">
          {introduction}
          <MessageDay at={firstDay} />
        </div>
      ) : (
        introduction
      )}
      {groups.length === 0 && options.mode === "user" && <p>{t.empty}</p>}
      {groups.map(({ first, turn, dayAt, messages, logs }, index) => {
        const message = messages[0]!;
        return (
          <Fragment key={first}>
            {dayAt !== null && (!compact || index > 0) && <MessageDay at={dayAt} />}
            <div
              className="library-message-group"
              data-role={message.role}
              data-first={first}
              data-turn={turn || undefined}
            >
              <div className="library-author">
                <span>{message.role === "assistant" ? (agentName ?? t.assistant) : t.user}</span>
                <span aria-hidden="true">{"·"}</span>
                <LibraryGroupTime messages={messages} seconds={options.times} />
              </div>
              <GroupBody first={first} messages={messages} options={options} logs={logs} />
            </div>
          </Fragment>
        );
      })}
      {document.tail.trim() && <MarkdownContent text={document.tail} className="library-markdown" />}
    </article>
  );
}

function GroupBody({
  first,
  messages,
  options,
  logs,
}: {
  first: number;
  messages: LibraryMessage[];
  options: ReadingOptions;
  logs: Map<number, LibraryMessage[]>;
}) {
  const t = useMessages(labels);
  const rows = [];
  for (let i = 0; i < messages.length; i++) {
    const part = messages[i]!;
    const updates = logs.get(i);
    if (updates) {
      rows.push(
        <details key={`work-${i}`} className="library-work" data-log={first + i}>
          <summary>{t.progress(updates.length)}</summary>
          <div className="library-progress">
            {updates.map((m, index) => (
              <LibraryMessageBody key={index} message={m} clock seconds={options.times} />
            ))}
          </div>
        </details>,
      );
      i += updates.length - 1;
    } else {
      rows.push(
        <LibraryMessageBody
          key={i}
          message={part}
          clock={options.times && part.role === "assistant"}
          seconds
        />,
      );
    }
  }
  return rows;
}
