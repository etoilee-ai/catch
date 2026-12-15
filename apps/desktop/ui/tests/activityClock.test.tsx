import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useNow } from "../src/lib/now";
import { formatActivity } from "../src/lib/messageTime";

const minute = 60_000;
const values = [new Date(2026, 11, 9, 23, 0, 10).getTime()];
function Activity() {
  const now = useNow(values);
  return <span>{formatActivity(values[0]!, "zh", now)}</span>;
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("refreshes an open list at 60 seconds, 60 minutes and midnight", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(values[0]! + 59_500));
  render(<Activity />);
  expect(screen.getByText("刚刚")).toBeTruthy();
  act(() => vi.advanceTimersByTime(500));
  expect(screen.getByText("1分钟前")).toBeTruthy();
  act(() => vi.advanceTimersByTime(58 * minute));
  expect(screen.getByText("59分钟前")).toBeTruthy();
  // Midnight comes ten seconds before this activity would reach one hour.
  act(() => vi.advanceTimersByTime(50_000));
  expect(screen.getByText("昨天")).toBeTruthy();
});

it("crosses the hour boundary and catches up after a sleeping page resumes", () => {
  vi.useFakeTimers();
  const at = new Date(2026, 11, 9, 12, 0, 10).getTime();
  const times = [at];
  function Row() {
    return <span>{formatActivity(at, "en", useNow(times))}</span>;
  }
  vi.setSystemTime(at + 3_599_500);
  render(<Row />);
  expect(screen.getByText("59 minutes ago")).toBeTruthy();
  act(() => vi.advanceTimersByTime(500));
  expect(screen.getByText("1 hour ago")).toBeTruthy();
  vi.setSystemTime(new Date(2026, 11, 10, 0, 3));
  fireEvent.focus(window);
  expect(screen.getByText("Yesterday")).toBeTruthy();
});
