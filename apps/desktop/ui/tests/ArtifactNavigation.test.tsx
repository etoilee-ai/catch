import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { testData } from "./fixture";
import { leaveSettings, openSettings, rail, renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(cleanup);

it.each(["preview", "row"])("returns from a linked conversation opened through the %s", async (from) => {
  const file = testData.artifacts![0]!;
  renderApp({
    ...testData,
    searchArtifacts: [{ ...file, name: file.title!, highlights: [[0, 6]], body: null }],
  });
  fireEvent.click(within(rail()).getByRole("button", { name: "资料" }));
  const search = await screen.findByRole("searchbox", { name: "搜索资料" });
  fireEvent.change(search, { target: { value: "Safari" } });
  fireEvent.click(screen.getByRole("button", { name: "所有项目" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^storefront/ }));
  const title = await screen.findByRole("button", { name: "Safari 白屏排查记录" });
  if (from === "preview") fireEvent.click(title);
  const origin = from === "preview" ? screen.getByRole("region", { name: "资料预览" }) : title.closest("li")!;
  const link = within(origin).getByRole("button", { name: "打开关联会话" });
  fireEvent.click(link);
  await screen.findByRole("region", { name: "对话" });
  expect(screen.queryByRole("heading", { name: "资料" })).toBeNull();
  const back = await screen.findByRole("button", { name: "返回资料" });
  expect(document.activeElement).toBe(back);

  // Settings and another project must keep the route back to the originating list.
  openSettings();
  leaveSettings();
  fireEvent.click(within(rail()).getByRole("button", { name: "全部项目" }));
  fireEvent.click(screen.getByRole("button", { name: "返回资料" }));
  expect(await screen.findByRole("searchbox", { name: "搜索资料" })).toBe(search);
  expect((search as HTMLInputElement).value).toBe("Safari");
  expect(within(screen.getByRole("main")).getByRole("button", { name: /^storefront/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Safari 白屏排查记录" })).toBe(title);
  expect(screen.queryByRole("button", { name: "返回资料" })).toBeNull();
  expect(screen.queryByRole("region", { name: "资料预览" }) !== null).toBe(from === "preview");
  expect(document.activeElement).toBe(link);
});

it.each(["away", "returned", "moved"])(
  "keeps a stable focus when the originating row disappears while %s",
  async (when) => {
    const data: FakeData = { ...testData, artifacts: [...testData.artifacts!] };
    const api = createFakeApi(data);
    renderApp(data, "zh", api);
    fireEvent.click(within(rail()).getByRole("button", { name: "资料" }));
    const search = await screen.findByRole("searchbox", { name: "搜索资料" });
    const filter = screen.getByRole("button", { name: "所有类型" });
    const title = await screen.findByRole("button", { name: "Safari 白屏排查记录" });
    const link = within(title.closest("li")!).getByRole("button", { name: "打开关联会话" });
    fireEvent.click(link);
    const back = await screen.findByRole("button", { name: "返回资料" });
    if (when !== "away") {
      fireEvent.click(back);
      if (when === "moved") filter.focus();
    }
    data.artifacts = data.artifacts!.filter((artifact) => artifact.title !== "Safari 白屏排查记录");
    act(() => api.announce({ edits: true }));
    if (when === "away") fireEvent.click(back);
    await waitFor(() => expect(link.isConnected).toBe(false));
    expect(document.activeElement).toBe(when === "moved" ? filter : search);
  },
);
