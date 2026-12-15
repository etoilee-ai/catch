import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { createFakeApi } from "./support/fakeApi";
import { testData } from "./fixture";
import { openSourceSettings, renderApp } from "./renderApp";

// Only macOS protects folders, so the section and its failure show there alone.
vi.mock("../src/lib/platform", async (original) => ({
  ...(await original<typeof import("../src/lib/platform")>()),
  isMac: true,
}));

afterEach(cleanup);

it("says why macOS's protected folders could not be read, and reads them again on retry", async () => {
  const api = createFakeApi(testData);
  const folderAccess = vi
    .fn<typeof api.folderAccess>()
    .mockRejectedValue({ kind: "failed", message: "database is locked" });
  renderApp(testData, "zh", { ...api, folderAccess });
  openSourceSettings();
  expect(await screen.findByRole("heading", { name: "受 macOS 保护的文件夹" })).toBeTruthy();
  expect(screen.getByText(/^读不到哪些项目在受保护的文件夹里/)).toBeTruthy();
  const calls = folderAccess.mock.calls.length;
  fireEvent.click(screen.getAllByRole("button", { name: "重试" }).at(-1)!);
  await waitFor(() => expect(folderAccess.mock.calls.length).toBeGreaterThan(calls));
});
