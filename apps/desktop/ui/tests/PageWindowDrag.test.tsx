import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { testData } from "./fixture";
import { rail, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock("../src/lib/platform", () => ({
  get isMac() {
    return platform.mac;
  },
  get isWindows() {
    return !platform.mac;
  },
}));
afterEach(cleanup);

it("keeps the prompts page draggable while its read is pending or failed", async () => {
  platform.mac = true;
  let fail!: (error: unknown) => void;
  renderApp(
    testData,
    "zh",
    createFakeApi(testData, {
      myPrompts: () => new Promise((_, reject) => (fail = reject)),
    }),
  );
  fireEvent.click(within(rail()).getByRole("button", { name: "我的提示词" }));
  await screen.findByRole("list", { name: "正在读取提示词" });
  expect(
    document.querySelector(".prompts-scroll .window-drag-region[data-tauri-drag-region]"),
  ).not.toBeNull();
  fail({ kind: "failed", message: "read failed" });
  await screen.findByRole("button", { name: "重试" });
  expect(
    document.querySelector(".prompts-scroll .window-drag-region[data-tauri-drag-region]"),
  ).not.toBeNull();
});

for (const mac of [true, false]) {
  for (const [name, root] of [
    ["首页", ".home"],
    ["全部项目", ".board-toolbar"],
    ["资料", ".artifacts-page"],
    ["我的提示词", ".prompts-scroll"],
  ]) {
    it(`${name} exposes top padding for dragging only on macOS (${mac})`, async () => {
      platform.mac = mac;
      renderApp(testData);
      fireEvent.click(within(rail()).getByRole("button", { name }));
      if (name === "我的提示词") await screen.findByRole("heading", { name });
      await waitFor(() => {
        const page = document.querySelector(root!);
        expect(page).not.toBeNull();
        expect(page!.querySelector(".window-drag-region") !== null).toBe(mac);
        expect(page!.querySelector(".window-drag-region[data-tauri-drag-region]") !== null).toBe(mac);
      });
    });
  }
  it(`settings sections expose top padding only on macOS (${mac})`, async () => {
    platform.mac = mac;
    renderApp(testData);
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    for (const name of ["通用", "来源与项目", "会话复用"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => {
        expect(document.querySelector(".settings-page .window-drag-region") !== null).toBe(mac);
        expect(
          document.querySelector(".settings-page .window-drag-region[data-tauri-drag-region]") !== null,
        ).toBe(mac);
      });
    }
  });
}
