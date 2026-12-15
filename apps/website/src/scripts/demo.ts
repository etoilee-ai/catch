import type { Messages } from "../i18n/messages.ts";
import { demoConversations, searchConversations, type Conversation } from "./demo-data.ts";

type Mode = "all" | "search" | "files" | "prompts";

function excerpt(text: string, query: string): HTMLParagraphElement {
  const result = document.createElement("p");
  const start = text.toLocaleLowerCase().indexOf(query.trim().toLocaleLowerCase());
  if (!query.trim() || start < 0) {
    result.textContent = `“${text}”`;
    return result;
  }
  const mark = document.createElement("mark");
  mark.textContent = text.slice(start, start + query.trim().length);
  result.append(`“${text.slice(0, start)}`, mark, `${text.slice(start + query.trim().length)}”`);
  return result;
}

function conversationRow(
  item: Conversation,
  mode: Mode,
  query: string,
  t: Messages,
  copy: (text: string) => void,
) {
  const row = document.createElement("article");
  row.className = "conversation";
  const icon = document.createElement("span");
  icon.className = `${item.mark}-mark`;
  icon.textContent = item.mark === "warm" ? "✳" : "◎";
  const content = document.createElement("div");
  const heading = document.createElement("h3");
  heading.textContent = mode === "files" ? item.file : item.title;
  content.append(heading, excerpt(item.text, query));
  if (mode === "files" || query.trim()) {
    const file = document.createElement("span");
    file.className = "file-ref";
    file.textContent = mode === "files" ? t.fromPrefix + item.title : `▤ ${item.file} · ${item.kind}`;
    content.append(file);
  }
  if (mode === "prompts") {
    const button = document.createElement("button");
    button.className = "copy-command";
    button.textContent = t.copyPrompt;
    button.addEventListener("click", () => copy(item.text));
    content.append(button);
  }
  const time = document.createElement("span");
  time.className = "conversation-time";
  time.textContent = mode === "files" ? item.kind : item.time;
  row.append(icon, content, time);
  return row;
}

export function setupDemo(t: Messages, copy: (text: string) => void): void {
  const query = document.querySelector<HTMLInputElement>("#demo-query")!;
  const results = document.querySelector<HTMLDivElement>("#demo-results")!;
  const tabs = [...document.querySelectorAll<HTMLButtonElement>("[data-mode]")];
  const conversations = demoConversations(t);
  let mode: Mode = "all";

  function render() {
    const matches = searchConversations(conversations, query.value);
    results.replaceChildren(...matches.map((item) => conversationRow(item, mode, query.value, t, copy)));
    if (!matches.length) {
      const empty = document.createElement("p");
      empty.className = "empty-result";
      empty.textContent = t.noResults;
      results.append(empty);
    }
    document.querySelector("#results-title")!.textContent =
      mode === "files"
        ? t.filesTitle
        : mode === "prompts"
          ? t.promptsTitle
          : query.value.trim()
            ? `${t.foundPrefix}${matches.length}${matches.length === 1 ? t.foundSingularSuffix : t.foundSuffix}`
            : t.recent;
    document.querySelector("#results-meta")!.textContent = query.value.trim() ? t.searchMeta : t.grouped;
  }

  function setMode(next: Mode) {
    mode = next;
    tabs.forEach((tab) => {
      const selected = tab.dataset.mode === mode;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    query.value = mode === "search" ? t.demoSearch : "";
    const tips: Record<Mode, string> = {
      all: t.defaultTip,
      search: t.searchTip,
      files: t.filesTip,
      prompts: t.promptsTip,
    };
    document.querySelector("#demo-tip")!.textContent = tips[mode];
    results.setAttribute("aria-labelledby", tabs.find((tab) => tab.dataset.mode === mode)!.id);
    render();
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => setMode(tab.dataset.mode as Mode));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const current = tabs.indexOf(tab);
      const index =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? tabs.length - 1
            : (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      tabs[index].focus();
      setMode(tabs[index].dataset.mode as Mode);
    });
  });
  document.querySelector("#search-form")!.addEventListener("submit", (event) => {
    event.preventDefault();
    render();
  });
  query.addEventListener("input", render);
  document.querySelector("#focus-search")!.addEventListener("click", () => query.focus());
  setMode("all");
}
