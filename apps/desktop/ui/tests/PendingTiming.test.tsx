import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Button } from "../src/shared/Button";
import { PENDING_DELAY_MS, PENDING_MIN_MS, usePendingAction } from "../src/shared/pending";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const spinner = () => document.querySelector(".spinner");
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("a pending button is busy at once but shows its spinner only after the delay", () => {
  const view = render(<Button pending>保存</Button>);
  const button = screen.getByRole("button", { name: "保存" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(spinner()).toBeNull();
  advance(PENDING_DELAY_MS - 1);
  expect(spinner()).toBeNull();
  advance(1);
  expect(spinner()).not.toBeNull();
  view.rerender(<Button>保存</Button>);
  expect(button.getAttribute("aria-busy")).toBeNull();
});

it("a wait shorter than the delay never shows a spinner", () => {
  const view = render(<Button pending>保存</Button>);
  advance(PENDING_DELAY_MS - 50);
  view.rerender(<Button>保存</Button>);
  advance(PENDING_DELAY_MS + PENDING_MIN_MS);
  expect(spinner()).toBeNull();
});

it("a shown spinner stays at least the minimum time, so it does not flash", () => {
  const view = render(<Button pending>保存</Button>);
  advance(PENDING_DELAY_MS);
  expect(spinner()).not.toBeNull();
  view.rerender(<Button>保存</Button>);
  advance(PENDING_MIN_MS - 1);
  expect(spinner()).not.toBeNull();
  advance(1);
  expect(spinner()).toBeNull();
});

it("a wait that starts again while the spinner is held does not flicker", () => {
  const view = render(<Button pending>保存</Button>);
  advance(PENDING_DELAY_MS);
  view.rerender(<Button>保存</Button>);
  advance(PENDING_MIN_MS / 2);
  view.rerender(<Button pending>保存</Button>);
  advance(PENDING_MIN_MS);
  expect(spinner()).not.toBeNull();
});

it("leaves no timer behind when the button goes away mid-wait", () => {
  const view = render(<Button pending>保存</Button>);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("the spinner takes the icon's place only while it shows", () => {
  const icon = <span data-testid="icon" />;
  render(
    <Button pending icon={icon}>
      复制上下文
    </Button>,
  );
  expect(screen.queryByTestId("icon")).not.toBeNull();
  advance(PENDING_DELAY_MS);
  expect(screen.queryByTestId("icon")).toBeNull();
  expect(spinner()).not.toBeNull();
});

function Reveal({ action }: { action: () => Promise<void> }) {
  const { pending, shown, start } = usePendingAction(action);
  return (
    <button type="button" aria-busy={pending || undefined} data-shown={shown || undefined} onClick={start}>
      在 Finder 中显示
    </button>
  );
}

it("a result icon replaces a spinner still in its minimum time", () => {
  const view = render(<Button pending>复制</Button>);
  advance(PENDING_DELAY_MS);
  view.rerender(<Button icon={<span data-testid="done" />}>已复制</Button>);
  expect(screen.queryByTestId("done")).not.toBeNull();
  expect(spinner()).toBeNull();
});

it("an action started twice before React renders runs once", () => {
  const action = vi.fn<() => Promise<void>>(() => new Promise<void>(() => {}));
  render(<Reveal action={action} />);
  const button = screen.getByRole("button");
  fireEvent.click(button);
  fireEvent.click(button);
  expect(action).toHaveBeenCalledTimes(1);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.dataset.shown).toBeUndefined();
  advance(PENDING_DELAY_MS);
  expect(button.dataset.shown).toBe("true");
});
