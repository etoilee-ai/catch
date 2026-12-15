import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { formatMessageTimeTooltip } from "../src/lib/messageTime";
import { MessageDay } from "../src/shared/MessageDay";
import { MessageTime } from "../src/shared/MessageTime";

const at = new Date(2026, 11, 9, 9, 40).getTime();
function show(atTime = at) {
  return render(
    <LocaleProvider systemLanguage="zh">
      <MessageTime at={atTime} />
    </LocaleProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows the full date on hover and keyboard focus", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  show();
  const time = screen.getByText("12 月 9 日 09:40");
  expect(time.getAttribute("datetime")).toBe(new Date(at).toISOString());
  expect(time.tabIndex).toBe(0);
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.mouseEnter(time);
  expect(screen.getByRole("tooltip").textContent).toBe(formatMessageTimeTooltip(at, "zh"));
  fireEvent.mouseLeave(time);
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => time.focus());
  expect(screen.getByRole("tooltip").id).toBe(time.getAttribute("aria-describedby"));
  act(() => time.blur());
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("updates the day separator at local midnight without reloading the conversation", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 23, 59, 59));
  render(
    <LocaleProvider systemLanguage="zh">
      <MessageDay at={at} />
    </LocaleProvider>,
  );
  expect(screen.getByText("今天 · 12 月 9 日 · 周三")).toBeTruthy();
  show();
  expect(screen.getByText("12 月 9 日 09:40")).toBeTruthy();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("昨天 · 12 月 9 日 · 周三")).toBeTruthy();
  expect(screen.getByText("12 月 9 日 09:40")).toBeTruthy();
});

it("keeps the full date open while either focus or hover remains", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  show();
  const time = screen.getByText("12 月 9 日 09:40");
  act(() => time.focus());
  fireEvent.mouseEnter(time);
  fireEvent.mouseLeave(time);
  expect(screen.getByRole("tooltip")).toBeTruthy();
  fireEvent.mouseEnter(time);
  act(() => time.blur());
  expect(screen.getByRole("tooltip")).toBeTruthy();
  fireEvent.mouseLeave(time);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("dismisses with Escape while retaining focus and leaves the next Escape to the page", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  show();
  const time = screen.getByText("12 月 9 日 09:40");
  act(() => time.focus());
  expect(screen.getByRole("tooltip")).toBeTruthy();
  expect(fireEvent.keyDown(time, { key: "Escape" })).toBe(false);
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(document.activeElement).toBe(time);
  expect(fireEvent.keyDown(time, { key: "Escape" })).toBe(true);
  act(() => time.blur());
  act(() => time.focus());
  expect(screen.getByRole("tooltip")).toBeTruthy();
});

it.each(["focus", "visibilitychange"])("refreshes a suspended page on %s", (event) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  show();
  vi.setSystemTime(new Date(2027, 0, 1, 12));
  fireEvent(event === "focus" ? window : document, new Event(event));
  expect(screen.getByText("2026 年 12 月 9 日 09:40")).toBeTruthy();
});

it("shares one timer across messages and stops it after the last unmount", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  const first = show();
  const second = show(at + 60_000);
  expect(vi.getTimerCount()).toBe(1);
  first.unmount();
  expect(vi.getTimerCount()).toBe(1);
  second.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("dismisses a hovered date even when keyboard focus is elsewhere", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  show();
  const time = screen.getByText("12 月 9 日 09:40");
  fireEvent.mouseEnter(time);
  expect(screen.getByRole("tooltip")).toBeTruthy();
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
});

it("leaves a modal's Escape alone while a date is hovered", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  show();
  const modal = document.createElement("dialog");
  modal.open = true;
  document.body.append(modal);
  fireEvent.mouseEnter(screen.getByText("12 月 9 日 09:40"));
  expect(fireEvent.keyDown(modal, { key: "Escape" })).toBe(true);
  expect(screen.getByRole("tooltip")).toBeTruthy();
  modal.remove();
});

it("keeps repeats of the dismissing Escape away from the page", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  show();
  const time = screen.getByText("12 月 9 日 09:40");
  act(() => time.focus());
  expect(fireEvent.keyDown(time, { key: "Escape" })).toBe(false);
  expect(fireEvent.keyDown(time, { key: "Escape", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(time, { key: "Escape", repeat: true })).toBe(false);
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(fireEvent.keyDown(time, { key: "Escape" })).toBe(true);
});

it("leaves Escape from a text field to its existing handler", () => {
  show();
  const field = document.createElement("input");
  document.body.append(field);
  act(() => field.focus());
  fireEvent.mouseEnter(document.querySelector("time")!);
  expect(fireEvent.keyDown(field, { key: "Escape" })).toBe(true);
  expect(screen.getByRole("tooltip")).toBeTruthy();
  field.remove();
});

it("dismisses the focused date before an earlier hovered date", () => {
  show();
  show(at + 60_000);
  const [first, second] = Array.from(document.querySelectorAll("time"));
  fireEvent.mouseEnter(first!);
  act(() => second!.focus());
  expect(screen.getAllByRole("tooltip")).toHaveLength(2);
  expect(fireEvent.keyDown(second!, { key: "Escape" })).toBe(false);
  const firstCard = document.getElementById(first!.getAttribute("aria-describedby")!)!;
  const secondCard = document.getElementById(second!.getAttribute("aria-describedby")!)!;
  expect(secondCard.hidden).toBe(true);
  expect(firstCard.hidden).toBe(false);
  expect(fireEvent.keyDown(second!, { key: "Escape", repeat: true })).toBe(false);
  expect(firstCard.hidden).toBe(false);
  expect(document.activeElement).toBe(second);
});

it("owns held Escape until release even after hover ends", () => {
  show();
  const time = document.querySelector("time")!;
  fireEvent.mouseEnter(time);
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
  fireEvent.mouseLeave(time);
  expect(fireEvent.keyDown(document.body, { key: "Escape", repeat: true })).toBe(false);
  fireEvent.keyUp(document.body, { key: "Escape" });
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
});

it("ends the Escape hold when the window loses focus", () => {
  show();
  const time = document.querySelector("time")!;
  fireEvent.mouseEnter(time);
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.mouseLeave(time);
  fireEvent.blur(window);
  expect(fireEvent.keyDown(document.body, { key: "Escape", repeat: true })).toBe(true);
});
