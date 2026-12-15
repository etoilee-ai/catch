import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { LibraryDocument } from "../src/widgets/LibraryDocument";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const at = new Date(2026, 11, 12, 13, 49).getTime();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
});
function message(role: "user" | "assistant", stampAt: number | null, text: string) {
  const stamp = stampAt === null ? "-" : new Date(stampAt).toISOString();
  const heading = role === "user" ? "User" : "Assistant";
  return `<!-- catch:message ${role} ${stamp} ${text.length} -->\n\n## ${heading}\n\n${text}\n\n`;
}
const document = (...messages: string[]) =>
  "<!-- catch:conversation:2 -->\n\n# Notes\n\n" + messages.join("");
function show(text: string, language = "zh") {
  return render(
    <LocaleProvider systemLanguage={language}>
      <LibraryDocument text={text} />
    </LocaleProvider>,
  );
}

it("groups consecutive agent replies with one author and keeps each message and its time", () => {
  const text = document(
    message("user", at, "Please continue."),
    message("assistant", at, "First update."),
    message("assistant", at, "First update."),
    message("assistant", at + 60_000, "### Evidence\n\n```ts\nconst result = true;\n```"),
    message("assistant", null, "Unknown time update."),
  );
  const { container } = show(text);
  expect(screen.getAllByText("Agent")).toHaveLength(1);
  expect(container.querySelectorAll('.library-message-group[data-role="assistant"]')).toHaveLength(1);
  expect(
    container.querySelectorAll('.library-message-group[data-role="assistant"] .library-message'),
  ).toHaveLength(4);
  expect(screen.getAllByText("First update.")).toHaveLength(2);
  expect(screen.getByRole("heading", { name: "Evidence" })).toBeTruthy();
  expect(screen.getByText("const result = true;")).toBeTruthy();
  expect(container.querySelector(".library-message-time")).toBeNull();
  expect(container.querySelectorAll(".library-author")[1]?.textContent).toContain("时间未知");
  const continuation = container.querySelectorAll<HTMLElement>(".library-message")[2]!;
  expect(continuation.tabIndex).toBe(-1);
  fireEvent.mouseEnter(continuation);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("starts new groups at user messages and local date boundaries", () => {
  const nextDay = new Date(2026, 11, 13, 0, 1).getTime();
  const { container } = show(
    document(
      message("assistant", at, "First reply."),
      message("assistant", null, "Unknown time."),
      message("assistant", nextDay, "Next day reply."),
      message("user", nextDay, "New request."),
      message("user", nextDay, "Another request."),
      message("assistant", nextDay, "New turn reply."),
    ),
  );
  expect(screen.getAllByText("Agent")).toHaveLength(3);
  expect(screen.getAllByText("你")).toHaveLength(2);
  expect(container.querySelectorAll(".library-message-group")).toHaveLength(5);
  expect(container.querySelectorAll(".message-day")).toHaveLength(2);
  const headers = Array.from(
    container.querySelectorAll(".library-author [tabindex]"),
    (el) => el.textContent,
  );
  expect(headers).toEqual(["13:49–时间未知", "00:01", "00:01", "00:01", "00:01"]);
});

it("appends updates to the same group without replacing its earlier messages", () => {
  const first = message("assistant", at, "Recorded reply.");
  const { container, rerender } = show(document(first), "en");
  const original = screen.getByText("Recorded reply.");
  rerender(
    <LocaleProvider systemLanguage="en">
      <LibraryDocument text={document(first, message("assistant", at + 60_000, "Later update."))} />
    </LocaleProvider>,
  );
  expect(screen.getByText("Recorded reply.")).toBe(original);
  expect(screen.getAllByText("Agent")).toHaveLength(1);
  expect(screen.getByText("1:49 PM–1:50 PM")).toBeTruthy();
  expect(container.querySelectorAll(".library-author")).toHaveLength(1);
});

it("keeps exact times only on the header, even for replies in the same minute", () => {
  show(document(message("assistant", at, "First."), message("assistant", at + 45000, "Last.")));
  const header = screen.getByText("13:49");
  act(() => header.focus());
  expect(screen.getByRole("tooltip").textContent).toContain("13:49:45 UTC");
  fireEvent.keyDown(header, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.mouseEnter(screen.getByText("Last."));
  expect(screen.queryByRole("tooltip")).toBeNull();
});

function reply(text: string, stage: "final" | "interim") {
  return message("assistant", at, text).replace(" -->", " " + stage + " -->");
}
it("collapses only confirmed progress before a completed answer, keeping unclassified and interrupted text", () => {
  const { container } = show(
    document(
      reply("Before interruption", "interim"),
      message("user", at, "New input"),
      reply("Unknown outcome", "interim"),
      message("assistant", at, "Stopped"),
      reply("Working", "interim"),
      reply("More", "interim"),
      reply("Done", "final"),
      reply("Next answer", "final"),
      reply("Still going", "interim"),
    ),
  );
  const logs = container.querySelectorAll("details");
  expect(logs).toHaveLength(1);
  expect(logs[0]!.open).toBe(false);
  expect(logs[0]!.textContent).toContain("工作过程 · 2 条进展");
  for (const text of [
    "Before interruption",
    "Unknown outcome",
    "Stopped",
    "Done",
    "Next answer",
    "Still going",
  ])
    expect(screen.getByText(text).closest("details")).toBeNull();
  expect(screen.getByText("More").closest("details")).toBe(logs[0]);
});
it("does not fold across dates or treat an empty final as an answer", () => {
  const next = new Date(2026, 11, 13, 1).toISOString();
  const { container } = show(
    document(
      reply("Old", "interim"),
      reply("New", "final").replace(new Date(at).toISOString(), next),
      reply("More", "interim"),
      reply(" ", "final"),
    ),
  );
  expect(container.querySelector("details")).toBeNull();
});
it("hides only standalone agent control messages and preserves user and code examples", () => {
  const directive = '::browser-complete{title="Checked page"}';
  const { container } = show(
    document(
      message("user", at, directive),
      reply(directive, "interim"),
      reply("~~~txt\n" + directive + "\n~~~", "final"),
      message("assistant", at, "::unknown{}"),
    ),
  );
  expect(container.querySelectorAll(".library-message")).toHaveLength(3);
  expect(container.querySelector("code")?.textContent).toContain(directive);
  expect(screen.getByText("::unknown{}")).toBeTruthy();
});

it("leaves unstructured and edited Markdown intact", () => {
  const { container } = show("# Notes\n\n## Assistant\n\nOriginal.\n\n## Assistant\n\nAnnotation.");
  expect(screen.getAllByRole("heading", { name: "Assistant" })).toHaveLength(2);
  expect(container.querySelector(".library-message-group")).toBeNull();
});
