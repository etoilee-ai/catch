import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SplitButton } from "../src/shared/SplitButton";

afterEach(cleanup);

function show() {
  const select = vi.fn<() => void>();
  render(
    <>
      <SplitButton
        label="接着做"
        onClick={vi.fn<() => void>()}
        menuLabel="其他操作"
        actions={[
          { label: "不可用", onSelect: vi.fn<() => void>(), disabled: true },
          { label: "换个 Agent", onSelect: vi.fn<() => void>() },
          { label: "复制上下文", onSelect: select },
        ]}
      />
      <button type="button">其他按钮</button>
    </>,
  );
  return { trigger: screen.getByRole("button", { name: "其他操作" }), select };
}

it.each(["ArrowDown", "ArrowUp"])("preserves %s on the main resume action", (key) => {
  show();
  const main = screen.getByRole("button", { name: "接着做" });
  main.focus();
  expect(fireEvent.keyDown(main, { key })).toBe(true);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(main);
});

it("opens at either end, skips disabled choices, and returns focus after selecting", () => {
  const { trigger, select } = show();
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const first = screen.getByRole("menuitem", { name: "换个 Agent" });
  const last = screen.getByRole("menuitem", { name: "复制上下文" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "ArrowUp" });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "Home" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "End" });
  expect(document.activeElement).toBe(last);
  fireEvent.click(last);
  expect(select).toHaveBeenCalledOnce();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "复制上下文" }));
});

it("focuses a choice on click and restores the trigger even when Escape comes from nowhere", () => {
  const { trigger } = show();
  fireEvent.click(trigger);
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "换个 Agent" }));
  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  act(() => screen.getByRole("button", { name: "其他按钮" }).focus());
  expect(screen.queryByRole("menu")).toBeNull();
});

it.each(["altKey", "ctrlKey", "metaKey", "shiftKey", "isComposing"])(
  "preserves %s navigation",
  (modifier) => {
    const { trigger } = show();
    trigger.focus();
    expect(fireEvent.keyDown(trigger, { key: "ArrowDown", [modifier]: true })).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    const first = screen.getByRole("menuitem", { name: "换个 Agent" });
    first.focus();
    expect(fireEvent.keyDown(first, { key: "ArrowDown", [modifier]: true })).toBe(true);
    expect(document.activeElement).toBe(first);
  },
);
