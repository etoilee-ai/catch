import type { Messages } from "../i18n/messages.ts";

export function decision(t: Messages) {
  return t.decision + t.rule;
}

export function originalCitation(t: Messages) {
  return t.originalFile + " · " + t.line;
}

// The document, both agents and the citations share this illustrative project.
export function demoConversations(t: Messages) {
  return [
    {
      id: "doc",
      icon: "file",
      name: t.homeDoc,
      date: t.document,
      title: t.docTitle,
      text: t.docBody,
      reply: t.docEnd,
      related: "original",
    },
    {
      id: "follow",
      icon: "terminal-cloud",
      name: "Codex",
      date: t.today,
      title: t.followTitle,
      text: t.followBody,
      reply: t.followEnd,
      related: "original",
    },
    {
      id: "original",
      icon: "sunburst",
      name: "Claude Code",
      date: t.yesterday,
      title: t.originalTitle,
      filename: t.originalFile,
      text: t.buttonName + decision(t),
      reply: t.originalEnd,
      related: "doc",
    },
    {
      id: "size",
      icon: "file",
      name: t.sizeDoc,
      date: t.document,
      title: t.sizeTitle,
      text: t.sizeBody,
      reply: t.sizeEnd,
      related: "export",
    },
    {
      id: "export",
      icon: "sunburst",
      name: "Claude Code",
      date: t.today,
      title: t.exportTitle,
      text: t.exportBody,
      reply: t.exportEnd,
      related: "size",
    },
    {
      id: "check",
      icon: "terminal-cloud",
      name: "Codex",
      date: t.today,
      title: t.copyTitle,
      text: t.copyPrompt,
      reply: t.copyReply,
      related: null,
    },
  ] as const;
}

export type DemoEntry = ReturnType<typeof demoConversations>[number];

export function searchConversations(items: readonly DemoEntry[], query: string) {
  const needle = query.trim().toLowerCase();
  return items.flatMap((item) => {
    const fields = [item.text, item.reply, item.title, item.name];
    if ("filename" in item) fields.push(item.filename);
    const snippet = fields.find((field) => field.toLowerCase().includes(needle));
    return snippet ? [{ ...item, snippet }] : [];
  });
}
