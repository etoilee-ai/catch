import type { Messages } from "../i18n/messages.ts";
import { demoConversations, searchConversations } from "./demo-data.ts";

export function ordinaryClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function highlight(node: HTMLElement, text: string, query: string) {
  node.replaceChildren();
  let start = 0;
  const lower = text.toLowerCase();
  let index = query ? lower.indexOf(query) : -1;
  while (index >= 0) {
    const mark = document.createElement("mark");
    mark.textContent = text.slice(index, index + query.length);
    node.append(text.slice(start, index), mark);
    start = index + query.length;
    index = lower.indexOf(query, start);
  }
  node.append(text.slice(start));
}

function setupSearch(t: Messages) {
  const records = demoConversations(t);
  const input = document.querySelector<HTMLInputElement>("#query")!;
  const clear = document.querySelector<HTMLButtonElement>("#clear")!;
  const results = document.querySelector<HTMLElement>("#results")!;
  const buttons = results.querySelectorAll<HTMLButtonElement>(".result");
  const choices = document.querySelectorAll<HTMLButtonElement>(".try button");
  input.readOnly = false;
  const search = () => {
    const q = input.value.trim().toLowerCase();
    const hits = searchConversations(records, q);
    document.querySelector("#count")!.textContent =
      hits.length + " " + (hits.length === 1 ? t.result : t.results);
    results.querySelector<HTMLElement>(".empty")!.hidden = hits.length > 0;
    clear.hidden = !input.value;
    for (const b of choices) b.setAttribute("aria-pressed", String(b.dataset.query!.toLowerCase() === q));
    for (const button of buttons) {
      const hit = hits.find((entry) => entry.id === button.dataset.source);
      button.disabled = false;
      button.hidden = !hit;
      if (hit) highlight(button.querySelector<HTMLElement>(".snip")!, hit.snippet, q);
    }
  };
  const setQuery = (query: string) => {
    input.value = query;
    search();
    input.focus({ preventScroll: true });
    input.select();
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-query]")) {
    b.addEventListener("click", () => setQuery(b.dataset.query!));
  }
  clear.addEventListener("click", () => setQuery(""));
  input.addEventListener("input", search);
  document.querySelector("#find")!.addEventListener("keydown", (event) => {
    if (!(event instanceof KeyboardEvent) || event.isComposing) return;
    const visible = Array.from(buttons).filter((b) => !b.hidden);
    const pos = visible.findIndex((b) => b === event.target);
    if (pos < 0 && event.target !== input) return;
    if (event.key === "Enter" && pos === -1) visible[0]?.click();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const dest = pos + (event.key === "ArrowDown" ? 1 : -1);
      if (dest < 0) input.focus();
      else visible[dest]?.focus();
    }
  });
  search();
}

export function setupDemo(t: Messages) {
  setupSearch(t);
  const record = document.querySelector<HTMLDialogElement>("#record")!;
  for (const trigger of document.querySelectorAll<HTMLElement>("[data-source]")) {
    trigger.onclick = (e) => {
      if (!ordinaryClick(e)) return;
      e.preventDefault();
      for (const panel of record.querySelectorAll<HTMLElement>("[data-record]")) {
        panel.hidden = panel.dataset.record !== trigger.dataset.source;
      }
      if (!record.open) record.showModal();
      record.querySelector<HTMLElement>(".sheet:not([hidden]) h3")!.focus({ preventScroll: true });
      record.querySelector(".content")!.scrollTop = 0;
    };
  }
  const guide = document.querySelector<HTMLDialogElement>("#guide")!;
  const status = guide.querySelector('[role="status"]')!;
  document.querySelector<HTMLElement>("[data-guide]")!.onclick = (e) => {
    if (!ordinaryClick(e)) return;
    e.preventDefault();
    status.textContent = "";
    guide.showModal();
  };
  guide.querySelector("[data-copy]")!.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(t.samplePrompt);
      status.textContent = t.copySuccess;
    } catch {
      status.textContent = t.copyFailure;
    }
  });
}
