import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { testData } from "./fixture";
import { openSettings, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

afterEach(cleanup);

it("can retry a partial storage measurement without losing the resume action", async () => {
  const api = createFakeApi(testData);
  const info = await api.localData("storage", null);
  let offline = true;
  vi.spyOn(api, "localData").mockImplementation(async () => ({
    ...info,
    paused: true,
    unavailable_libraries: offline ? ["/Volumes/Archive"] : [],
  }));
  renderApp(testData, "zh", api, "home");
  openSettings();
  fireEvent.click(screen.getByRole("button", { name: "我的数据" }));
  expect(await screen.findByText(/未计入/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "重新开始收集" })).toBeTruthy();
  offline = false;
  fireEvent.click(screen.getByRole("button", { name: "重新统计" }));
  await waitFor(() => expect(screen.queryByText(/未计入/)).toBeNull());
  expect(screen.getByRole("button", { name: "重新开始收集" })).toBeTruthy();
});
