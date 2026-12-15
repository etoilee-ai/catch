import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { CopyButton } from "../src/shared/CopyButton";

afterEach(cleanup);

it("starts clipboard IO inside the click and guards repeats while retaining focus", async () => {
  let finish!: () => void;
  const copy = vi.fn<(text: string) => Promise<void>>(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(
    <LocaleProvider systemLanguage="zh">
      <CopyButton text="npm update" label="复制 npm 更新命令" onCopy={copy} />
    </LocaleProvider>,
  );
  const button = screen.getByRole("button", { name: "复制 npm 更新命令" });
  button.focus();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(copy.mock.calls).toEqual([["npm update"]]);
  expect(button.getAttribute("data-variant")).toBe("ghost");
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(button);
  await act(async () => finish());
  expect(button.textContent).toBe("已复制");
  expect(screen.getByRole("status").textContent).toBe("已复制");
  expect(screen.getByRole("tooltip").textContent).toBe("复制 npm 更新命令");
});

it("clears a previous success before reporting a failed repeat and allows retry", async () => {
  const copy = vi
    .fn<(text: string) => Promise<void>>()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("clipboard unavailable"))
    .mockResolvedValueOnce(undefined);
  render(
    <LocaleProvider systemLanguage="zh">
      <CopyButton text="brew upgrade" label="复制 Homebrew 更新命令" onCopy={copy} />
    </LocaleProvider>,
  );
  const button = screen.getByRole("button", { name: "复制 Homebrew 更新命令" });
  fireEvent.click(button);
  await waitFor(() => expect(button.textContent).toBe("已复制"));
  fireEvent.click(button);
  expect(screen.getByRole("status").textContent).toBe("");
  expect((await screen.findByRole("alert")).textContent).toBe("未能复制，请重试。");
  expect(button.textContent).toBe("");
  fireEvent.click(button);
  await waitFor(() => expect(button.textContent).toBe("已复制"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(copy).toHaveBeenCalledTimes(3);
});

it("does not attribute an in-flight copy's result to replacement text", async () => {
  let finish!: () => void;
  const copy = vi
    .fn<(text: string) => Promise<void>>()
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(undefined);
  const view = (text: string) => (
    <LocaleProvider systemLanguage="en">
      <CopyButton text={text} label="Copy npm update command" onCopy={copy} />
    </LocaleProvider>
  );
  const rendered = render(view("old command"));
  const button = screen.getByRole("button", { name: "Copy npm update command" });
  fireEvent.click(button);
  rendered.rerender(view("new command"));
  await act(async () => finish());
  expect(button.textContent).toBe("");
  expect(screen.getByRole("status").textContent).toBe("");
  fireEvent.click(button);
  await waitFor(() => expect(button.textContent).toBe("Copied"));
  expect(copy.mock.calls).toEqual([["old command"], ["new command"]]);
});
