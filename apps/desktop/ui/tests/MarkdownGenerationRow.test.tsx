import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { Api } from "../src/api";
import { MarkdownGenerationRow } from "../src/widgets/MarkdownGenerationRow";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);

it.each([false, true])("preserves keyboard focus after retry succeeds (focus moved: %s)", async (moved) => {
  let state: Awaited<ReturnType<Api["markdownGeneration"]>> = { kind: "failed" };
  let finish = () => {};
  const api = createFakeApi(testData, {
    markdownGeneration: async () => state,
    setMarkdownGeneration: () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  });
  renderWithProviders(
    <>
      <MarkdownGenerationRow />
      <button type="button">Other action</button>
    </>,
    { api },
  );
  const retry = await screen.findByRole("button", { name: "重试生成" });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(retry.getAttribute("aria-busy")).toBe("true"));
  const other = screen.getByRole("button", { name: "Other action" });
  if (moved) other.focus();
  await act(async () => {
    state = { kind: "preparing" };
    finish();
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "重试生成" })).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(moved ? other : screen.getByRole("switch", { name: "自动更新" })),
  );
});

it("keeps the stored switch value and focus until the write and refreshed state finish", async () => {
  let state: Awaited<ReturnType<Api["markdownGeneration"]>> = { kind: "current" };
  let finish = () => {};
  const save = vi.fn<Api["setMarkdownGeneration"]>(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const api = createFakeApi(testData, {
    markdownGeneration: async () => state,
    setMarkdownGeneration: save,
  });
  renderWithProviders(<MarkdownGenerationRow />, { api });
  const toggle = await screen.findByRole("switch", { name: "自动更新" });
  toggle.focus();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledWith(false);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(toggle.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(toggle);
  await act(async () => {
    state = { kind: "paused" };
    finish();
  });
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(await screen.findByText("已暂停，已有文件仍可阅读")).toBeTruthy();
  expect(document.activeElement).toBe(toggle);
});

it("retains the paused value when enabling fails and allows another attempt", async () => {
  const save = vi
    .fn<Api["setMarkdownGeneration"]>()
    .mockRejectedValueOnce({ kind: "failed", message: "permission denied", retryable: false })
    .mockResolvedValue(undefined);
  const api = createFakeApi(testData, {
    markdownGeneration: async () => ({ kind: "paused" }),
    setMarkdownGeneration: save,
  });
  renderWithProviders(<MarkdownGenerationRow />, { api });
  const toggle = await screen.findByRole("switch", { name: "自动更新" });
  fireEvent.click(toggle);
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    expect.stringContaining("无法更改自动更新设置"),
  );
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await waitFor(() => expect(toggle.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(toggle);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenLastCalledWith(true);
});

it("shows a generation failure as enabled, with separate retry and pause actions", async () => {
  const save = vi.fn<Api["setMarkdownGeneration"]>().mockResolvedValue(undefined);
  const api = createFakeApi(testData, {
    markdownGeneration: async () => ({ kind: "failed" }),
    setMarkdownGeneration: save,
  });
  renderWithProviders(<MarkdownGenerationRow />, { api, client: new QueryClient() });
  const toggle = await screen.findByRole("switch", { name: "自动更新" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText("无法生成会话文件，请检查磁盘空间和目录权限")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重试生成" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(true));
  await waitFor(() => expect(toggle.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(toggle);
  await waitFor(() => expect(save).toHaveBeenLastCalledWith(false));
});
