import type { Messages } from "../i18n/messages.ts";

// The sample library, citations and search results refer to the same three files.
export function demoConversations(t: Messages) {
  return [
    {
      id: "home",
      file: t.homeDoc,
      text: t.homePrompt,
      match: t.homeMatch,
      reply: t.homeReply,
      agent: "Claude Code",
    },
    {
      id: "layout",
      file: t.layoutDoc,
      changedFile: "homepage.tsx",
      text: t.layoutPrompt,
      match: t.demoSearch,
      reply: t.layoutReply,
      agent: "Codex",
    },
    {
      id: "copy",
      file: t.copyDoc,
      text: t.copyPrompt,
      match: t.copyMatch,
      reply: t.copyReply,
      agent: "Claude Code",
    },
  ];
}

export function searchConversations<T extends { file: string; text: string; changedFile?: string }>(
  items: T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  return items.filter((item) =>
    [item.file, item.text, item.changedFile].some((value) => value?.toLowerCase().includes(needle)),
  );
}
