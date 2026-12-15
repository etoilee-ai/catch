import type { Session } from "../api";
import { firstSentence, foldCode, oneLine } from "../lib/format";
import { defineMessages, useMessages } from "../lib/i18n";

const messages = defineMessages(
  { code: (lines: number) => `‹代码 ${lines} 行›`, imageMessage: "图片消息" },
  { code: (lines) => `‹code, ${lines} ${lines === 1 ? "line" : "lines"}›`, imageMessage: "Image message" },
);

/**
 * The first sentence of what the user said, on one line with each code block folded into a marker
 * (PRD FR-11), wherever the UI shows the user's words in short.
 */
export function useFirstSentence(): (prompt: string) => string {
  const t = useMessages(messages);
  return (prompt) => oneLine(firstSentence(foldCode(prompt, t.code)));
}

type ConversationWords = Pick<Session, "source_title" | "first_prompt" | "has_user_image">;

export function useConversationTitle(): (session: ConversationWords) => string | null {
  const labelOf = useConversationLabel();
  return (session) => labelOf(session).title;
}

/** A source title names the conversation; the first sentence stays available for its tooltip. */
export function useConversationLabel() {
  const t = useMessages(messages);
  const sentenceOf = useFirstSentence();
  return (session: ConversationWords) => {
    const first = session.first_prompt === null ? null : sentenceOf(session.first_prompt);
    const title = session.source_title ?? first ?? (session.has_user_image ? t.imageMessage : null);
    return { title, first };
  };
}
