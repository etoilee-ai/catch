import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { testData, syncWrote } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(cleanup);

async function showArtifacts(data: FakeData = testData) {
  const api = createFakeApi(data);
  renderApp(data, "zh", api);
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "页面" })).getByRole("button", { name: "资料" }),
  );
  await screen.findByRole("button", { name: "所有类型" });
  return api;
}

it("hides missing files by default and toggles them through the archived-style menu", async () => {
  await showArtifacts();
  expect(screen.queryByRole("button", { name: "invoices-by-month.csv" })).toBeNull();
  expect(screen.getByRole("button", { name: "Safari 白屏排查记录" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "更多选项" }));
  const option = screen.getByRole("menuitemcheckbox", { name: "显示找不到文件的资料" });
  expect(option.getAttribute("aria-checked")).toBe("false");
  expect(option.querySelector("input")).toBeNull();
  expect(option.querySelector("svg")).toBeNull();
  fireEvent.click(option);
  expect(option.getAttribute("aria-checked")).toBe("true");
  expect(option.querySelector("svg")).not.toBeNull();
  expect(screen.getByRole("button", { name: "invoices-by-month.csv" })).toBeTruthy();
  fireEvent.click(option);
  expect(screen.queryByRole("button", { name: "invoices-by-month.csv" })).toBeNull();
});

it("offers missing records only in the empty result and preserves the current search", async () => {
  const missing = testData.artifacts!.find((a) => a.missing)!;
  await showArtifacts({
    ...testData,
    searchArtifacts: [{ ...missing, name: "invoices-by-month.csv", body: null, highlights: [[0, 8]] }],
  });
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索资料" }), { target: { value: "invoices" } });
  expect(await screen.findByText("0 份资料")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "invoices-by-month.csv" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看找不到文件的记录" }));
  expect(screen.getByRole("button", { name: "invoices-by-month.csv" })).toBeTruthy();
  expect(screen.getByText("1 份资料")).toBeTruthy();
  expect((screen.getByRole("searchbox", { name: "搜索资料" }) as HTMLInputElement).value).toBe("invoices");
});

it("keeps filters and recovery available when every file is missing", async () => {
  await showArtifacts({ ...testData, artifacts: testData.artifacts?.filter((artifact) => artifact.missing) });
  expect(screen.queryByText("还没有资料")).toBeNull();
  expect(screen.getByText("这些资料的原文件暂时找不到，你仍可以查看来源对话。")).toBeTruthy();
  expect(screen.getByRole("button", { name: "所有类型" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "查看找不到文件的记录" }));
  fireEvent.click(screen.getByRole("button", { name: "打开关联会话" }));
  expect(await screen.findByRole("heading", { name: "billing" })).toBeTruthy();
});

it("restores a file after refresh and has no missing entry when none exist", async () => {
  const data = { ...testData, artifacts: testData.artifacts?.map((artifact) => ({ ...artifact })) };
  const api = await showArtifacts(data);
  expect(screen.queryByRole("button", { name: "invoices-by-month.csv" })).toBeNull();
  data.artifacts = data.artifacts?.map((artifact) => ({ ...artifact, missing: false }));
  act(() => api.announce(syncWrote));
  await waitFor(() => expect(screen.getByRole("button", { name: "invoices-by-month.csv" })).toBeTruthy());
  expect(screen.queryByRole("button", { name: "更多选项" })).toBeNull();
});

it("joins hits to visible files, ordering names first and preserving the full list on clear", async () => {
  const [doc, other] = testData.artifacts!;
  const web = { ...other!, title: "登录示例" };
  const api = await showArtifacts({
    ...testData,
    artifacts: [doc!, web],
    searchArtifacts: [
      { ...web, name: web.title, highlights: [[0, 2]], body: null },
      {
        ...doc!,
        name: "Safari 白屏排查.md",
        highlights: [],
        body: { snippet: "查找登录", highlights: [[2, 4]] },
      },
    ],
  });
  const field = screen.getByRole("searchbox", { name: "搜索资料" });
  fireEvent.change(field, { target: { value: "  登录 " } });
  expect(screen.queryByText("没有符合条件的资料")).toBeNull();
  const match = await screen.findByText("登录", { selector: ".artifact-excerpt mark" });
  expect(match.closest("button")?.textContent).toContain("Safari");
  expect(api.callsOf("searchArtifacts")).toEqual([["登录"]]);
  const results = screen.getByRole("main").querySelectorAll(".artifact-open");
  expect(results[0]?.textContent).toContain(web.title);
  expect(results[1]?.textContent).toContain("Safari");
  fireEvent.change(field, { target: { value: "" } });
  expect(screen.queryByText("登录", { selector: ".artifact-excerpt mark" })).toBeNull();
  expect(screen.queryByRole("button", { name: "清除筛选" })).toBeNull();
});

it("keeps the missing preview when a refresh drops a body hit, until the search changes", async () => {
  const doc = testData.artifacts![0]!;
  const data: FakeData = {
    ...testData,
    artifacts: [doc],
    searchArtifacts: [
      {
        ...doc,
        name: "Safari 白屏排查.md",
        highlights: [],
        body: { snippet: "查找登录", highlights: [[2, 4]] },
      },
    ],
  };
  const api = await showArtifacts(data);
  const field = screen.getByRole("searchbox", { name: "搜索资料" });
  fireEvent.change(field, { target: { value: "登录" } });
  fireEvent.click(await screen.findByText("登录", { selector: ".artifact-excerpt mark" }));
  const pane = await screen.findByRole("region", { name: "资料预览" });
  data.artifacts = [{ ...doc, missing: true }];
  data.searchArtifacts = [];
  act(() => api.announce(syncWrote));
  await waitFor(() => expect(api.callsOf("searchArtifacts")).toHaveLength(2));
  await screen.findByText("0 份资料");
  expect(pane.isConnected).toBe(true);
  expect((await within(pane).findByRole("status")).textContent).toMatch(/移动或删除/);
  fireEvent.change(field, { target: { value: "新关键词" } });
  await waitFor(() => expect(pane.isConnected).toBe(false));
});
