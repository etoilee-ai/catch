import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CopyContext } from "../src/widgets/CopyContext";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("pauses the masking note while it is read, then resumes even when the copy button has focus", async () => {
  vi.useFakeTimers();
  const read = async () => ({ markdown: "context", masked: 0 });
  renderWithProviders(<CopyContext what="today" label="复制今天的对话清单" read={read} />, {
    api: createFakeApi(testData),
  });
  const button = screen.getByRole("button", { name: "复制今天的对话清单" });
  button.focus();
  await act(async () => {
    fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(0);
  });
  const note = screen.getByRole("status");
  fireEvent.mouseEnter(note);
  await act(() => vi.advanceTimersByTimeAsync(10000));
  expect(screen.getByRole("status")).toBe(note);
  fireEvent.mouseLeave(note);
  await act(() => vi.advanceTimersByTimeAsync(6000));
  expect(screen.queryByRole("status")).toBeNull();
});

it.each([0, 2])(
  "shows a transient button result and masking note even when %s secrets were masked",
  async (masked) => {
    vi.useFakeTimers();
    const copyText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    const read = vi
      .fn<() => Promise<{ markdown: string; masked: number }>>()
      .mockResolvedValue({ markdown: "reviewed context", masked });
    renderWithProviders(<CopyContext what="today" label="复制今天的对话清单" read={read} />, {
      api: createFakeApi(testData, { copyText }),
    });
    const button = screen.getByRole("button", { name: "复制今天的对话清单" });
    button.focus();
    await act(async () => {
      fireEvent.click(button);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(within(button).getByText("已复制")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(`已打码 ${masked} 处，粘贴前请检查`);
    expect(copyText).toHaveBeenCalledWith("reviewed context");
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(button.textContent).toBe("复制今天的对话清单");
    expect(screen.getByRole("status")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.queryByRole("status")).toBeNull();
    expect(document.activeElement).toBe(button);
  },
);

it("restarts both feedback deadlines for a repeated copy", async () => {
  vi.useFakeTimers();
  const read = vi
    .fn<() => Promise<{ markdown: string; masked: number }>>()
    .mockResolvedValueOnce({ markdown: "first", masked: 0 })
    .mockResolvedValue({ markdown: "second", masked: 2 });
  renderWithProviders(<CopyContext what="project" label="复制上下文" read={read} />, {
    api: createFakeApi(testData),
  });
  const button = screen.getByRole("button", { name: "复制上下文" });
  await act(async () => {
    fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(() => vi.advanceTimersByTimeAsync(2500));
  await act(async () => {
    fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(within(button).getByText("已复制")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("已打码 2 处");
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(button.textContent).toBe("复制上下文");
  expect(screen.queryByRole("status")).toBeNull();
});

it("guards the read immediately, keeps errors until dismissal, and retries without stale feedback", async () => {
  vi.useFakeTimers();
  let finish!: (value: { markdown: string; masked: number }) => void;
  const read = vi
    .fn<() => Promise<{ markdown: string; masked: number }>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({ markdown: "context", masked: 0 });
  const copyText = vi
    .fn<(text: string) => Promise<void>>()
    .mockRejectedValueOnce({ kind: "failed", message: "clipboard locked" })
    .mockResolvedValue(undefined);
  renderWithProviders(<CopyContext what="project" label="复制上下文" read={read} />, {
    api: createFakeApi(testData, { copyText }),
  });
  const button = screen.getByRole("button", { name: "复制上下文" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(read).toHaveBeenCalledTimes(1);
  expect(button.getAttribute("aria-busy")).toBe("true");
  await act(async () => {
    finish({ markdown: "context", masked: 0 });
    await vi.advanceTimersByTimeAsync(0);
  });
  expectTechnicalDetails("clipboard locked", screen.getByRole("alert"));
  await act(() => vi.advanceTimersByTimeAsync(60000));
  const close = screen.getByRole("button", { name: "关闭复制提示" });
  close.focus();
  fireEvent.click(close);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(button);
  await act(async () => {
    fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(within(button).getByText("已复制")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("does not write a late context after its page was left", async () => {
  let finish!: (value: { markdown: string; masked: number }) => void;
  const read = () =>
    new Promise<{ markdown: string; masked: number }>((resolve) => {
      finish = resolve;
    });
  const copyText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  const view = renderWithProviders(<CopyContext what="project" label="复制上下文" read={read} />, {
    api: createFakeApi(testData, { copyText }),
  });
  fireEvent.click(screen.getByRole("button", { name: "复制上下文" }));
  view.unmount();
  await act(() => finish({ markdown: "context", masked: 0 }));
  expect(copyText).not.toHaveBeenCalled();
});

it("keeps the failure explanation while a retry waits, then replaces it on success", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const copyText = vi
    .fn<(text: string) => Promise<void>>()
    .mockRejectedValueOnce({ kind: "failed", message: "clipboard locked" })
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
  const read = async () => ({ markdown: "context", masked: 0 });
  renderWithProviders(<CopyContext what="project" label="复制上下文" read={read} />, {
    api: createFakeApi(testData, { copyText }),
  });
  const button = screen.getByRole("button", { name: "复制上下文" });
  await act(async () => {
    fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(0);
  });
  const failure = screen.getByRole("alert");
  await act(async () => {
    fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByRole("alert")).toBe(failure);
  expect(button.getAttribute("aria-busy")).toBe("true");
  await act(async () => {
    finish();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(within(button).getByText("已复制")).toBeTruthy();
});
