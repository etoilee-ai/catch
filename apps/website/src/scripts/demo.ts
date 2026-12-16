import type { Messages } from "../i18n/messages.ts";
import { demoConversations, searchConversations } from "./demo-data.ts";

function highlight(span: HTMLElement, text: string, query: string) {
  const start = text.toLowerCase().indexOf(query.toLowerCase());
  if (!query || start < 0) {
    span.textContent = text;
    return;
  }
  const mark = document.createElement("mark");
  mark.textContent = text.slice(start, start + query.length);
  span.replaceChildren(text.slice(0, start), mark, text.slice(start + query.length));
}

export function setupDemo(t: Messages): void {
  const picker = document.querySelector<HTMLSelectElement>(".doc-pick select")!;
  const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="doc"]')];
  function select(id: string) {
    for (const radio of radios) radio.checked = radio.value === id;
    picker.value = id;
  }
  picker.addEventListener("change", () => select(picker.value));
  for (const radio of radios) radio.addEventListener("change", () => select(radio.value));
  for (const link of document.querySelectorAll<HTMLAnchorElement>("a[data-doc]")) {
    link.addEventListener("click", () => select(link.dataset.doc!));
  }

  const files = document.querySelector<HTMLInputElement>("#tab-files")!;
  document.querySelector("[data-file]")!.addEventListener("click", () => {
    files.checked = true;
    files.focus({ preventScroll: true });
  });
  const query = document.querySelector<HTMLInputElement>("#demo-query")!;
  query.readOnly = false;
  const records = demoConversations(t);
  const empty = document.querySelector<HTMLElement>(".empty-result")!;
  function render() {
    const results = searchConversations(records, query.value);
    empty.hidden = results.length !== 0;
    for (const doc of records) {
      const row = document.querySelector<HTMLElement>(`[data-result="${doc.id}"]`)!;
      row.hidden = !results.includes(doc);
      if (!row.hidden) highlight(row.querySelector("p span")!, doc.text, query.value.trim());
    }
  }
  query.addEventListener("input", render);
  render();
}

// The full example stays readable until the visitor chooses to replay it.
export function setupPlayback(t: Messages): void {
  const button = document.querySelector<HTMLButtonElement>(".hero-actions button")!;
  const example = document.querySelector<HTMLElement>(".handoff")!;
  const stages = [".saved", ".bridge", ".recall", ".answer", ".cite"].map((selector) =>
    example.querySelector<HTMLElement>(selector)!,
  );
  let timers: ReturnType<typeof setTimeout>[] = [];
  function stop() {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
    for (const stage of stages) delete stage.dataset.waiting;
    example.classList.remove("playing");
    button.setAttribute("aria-pressed", "false");
    button.querySelector("span")!.textContent = t.explore;
  }
  button.hidden = false;
  button.addEventListener("click", () => {
    if (timers.length) return stop();
    button.setAttribute("aria-pressed", "true");
    button.querySelector("span")!.textContent = t.stop;
    example.classList.add("playing");
    const delays = [1700, 2700, 3500, 5100, 6200];
    stages.forEach((stage, index) => {
      stage.dataset.waiting = "";
      timers.push(setTimeout(() => delete stage.dataset.waiting, delays[index]));
    });
    timers.push(setTimeout(stop, 8000));
  });
}
