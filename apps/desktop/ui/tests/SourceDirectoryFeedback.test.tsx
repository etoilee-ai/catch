import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { testData } from "./fixture";
import { openSourceSettings, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";
import { expectTechnicalDetails, sentenceText } from "./support/technicalDetails";

afterEach(cleanup);

it("shows saving only after a folder is chosen and restores the original action on success", async () => {
  const api = createFakeApi(testData);
  let picked!: (directory: string | null) => void;
  let written!: () => void;
  vi.spyOn(api, "pickDirectory").mockImplementation(
    () =>
      new Promise((resolve) => {
        picked = resolve;
      }),
  );
  const write = vi.spyOn(api, "setSourceDirectory").mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        written = resolve;
      }),
  );
  renderApp(testData, "zh", api);
  openSourceSettings();
  const choose = await screen.findByRole("button", { name: "更换 Claude Code 的配置目录" });
  expect(choose.textContent).toBe("更换配置目录…");
  fireEvent.click(choose);
  await waitFor(() => expect(choose).toHaveProperty("disabled", true));
  expect(screen.queryByText("正在保存…")).toBeNull();
  expect(write).not.toHaveBeenCalled();
  await act(async () => picked("/Users/dev/.claude"));
  const saving = await screen.findByRole("button", { name: "正在保存 Claude Code 会话位置" });
  expect(saving.textContent).toBe("正在保存…");
  expect(saving.getAttribute("aria-busy")).toBe("true");
  expect(saving).toHaveProperty("disabled", true);
  expect(write).toHaveBeenCalledWith("claude-code", "/Users/dev/.claude");
  await act(async () => written());
  await waitFor(() => expect(choose).toHaveProperty("disabled", false));
  expect(screen.queryByText("正在保存…")).toBeNull();
});

it("does not save or show a saving phase when the picker is cancelled", async () => {
  const api = createFakeApi(testData);
  const pick = vi.spyOn(api, "pickDirectory").mockResolvedValue(null);
  const write = vi.spyOn(api, "setSourceDirectory");
  renderApp(testData, "zh", api);
  openSourceSettings();
  const choose = await screen.findByRole("button", { name: "更换 Claude Code 的配置目录" });
  fireEvent.click(choose);
  await waitFor(() => expect(pick).toHaveBeenCalledOnce());
  await waitFor(() => expect(choose).toHaveProperty("disabled", false));
  expect(screen.queryByText("正在保存…")).toBeNull();
  expect(write).not.toHaveBeenCalled();
});

it("shows which reset is being saved and restores it with a reason after failure", async () => {
  const data = { ...testData, sourceDirectories: { "claude-code": "/Users/dev/custom" } };
  let fail!: (reason: unknown) => void;
  const api = createFakeApi(data, {
    setSourceDirectory: () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  });
  renderApp(data, "zh", api);
  openSourceSettings();
  const reset = await screen.findByRole("button", { name: "恢复 Claude Code 默认位置" });
  fireEvent.click(reset);
  const saving = await screen.findByRole("button", { name: "正在保存 Claude Code 会话位置" });
  expect(saving).toBe(reset);
  expect(api.callsOf("setSourceDirectory")).toEqual([["claude-code", null]]);
  await act(async () =>
    fail({ kind: "store", reason: { code: "system", detail: "database is locked" }, retryable: true }),
  );
  expect(sentenceText(await screen.findByRole("alert"))).toBe(
    "Catch 读写自己的数据时出错。请重试；如果一直出错，请重新打开 Catch。",
  );
  expectTechnicalDetails("database is locked");
  expect(reset).toHaveProperty("disabled", false);
  expect(reset.getAttribute("aria-busy")).not.toBe("true");
});
