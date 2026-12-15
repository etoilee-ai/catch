import type { Messages } from "../i18n/messages.ts";

export interface Conversation {
  title: string;
  text: string;
  file: string;
  kind: string;
  mark: "warm" | "cool";
  time: string;
}

/** Illustrative marketing content, never a read of a visitor's sessions or files. */
export function demoConversations(t: Messages): Conversation[] {
  return [
    {
      title: t.breatheTitle,
      text: t.demoBreathe,
      file: t.demoPageFile,
      kind: "HTML",
      mark: "warm",
      time: t.today,
    },
    {
      title: t.hierarchyTitle,
      text: t.demoHierarchy,
      file: t.hierarchyFile,
      kind: "MD",
      mark: "cool",
      time: t.yesterday,
    },
    {
      title: t.demoCopyTitle,
      text: t.demoCopy,
      file: t.demoCopyFile,
      kind: "MD",
      mark: "warm",
      time: t.monday,
    },
  ];
}

export function searchConversations(conversations: Conversation[], query: string): Conversation[] {
  const needle = query.trim().toLocaleLowerCase();
  return conversations.filter((item) =>
    `${item.title} ${item.text} ${item.file}`.toLocaleLowerCase().includes(needle),
  );
}
