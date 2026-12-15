import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

vi.mock("../src/lib/platform", () => ({ isMac: true, isWindows: false }));
afterEach(cleanup);

it("keeps All Projects draggable when every project is hidden", async () => {
  renderApp({ ...testData, projects: [], hiddenProjects: testData.projects });
  await screen.findByText("项目都已隐藏");
  expect(document.querySelector(".projects-page > [data-tauri-drag-region]")).not.toBeNull();
});

it("keeps All Projects draggable while reading and after a failure", async () => {
  let fail!: (error: unknown) => void;
  renderApp(
    testData,
    "zh",
    createFakeApi(testData, {
      listProjects: () => new Promise((_, reject) => (fail = reject)),
    }),
  );
  await screen.findByRole("list", { name: "正在读取会话" });
  expect(document.querySelector(".projects-page > [data-tauri-drag-region]")).not.toBeNull();
  fail({ kind: "failed", message: "read failed" });
  await screen.findByText("读不到对话");
  expect(document.querySelector(".projects-page > [data-tauri-drag-region]")).not.toBeNull();
});
