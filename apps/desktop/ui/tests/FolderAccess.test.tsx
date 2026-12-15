import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FolderAccessState } from "../src/api";
import { testData } from "./fixture";
import { openProject, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** storefront is in Desktop, where macOS answered `state` (ADR-0011). */
function inDesktop(state: FolderAccessState): FakeData {
  return {
    ...testData,
    folderAccess: [{ folder: "desktop", state, project_ids: ["/Users/dev/work/storefront"] }],
  };
}

/** The fake over `data`, where macOS allows a folder once Catch asks for it, as it answers here. */
function allowing(data: FakeData) {
  return afterWrite(createFakeApi(data), "requestFolderAccess", (folder) => {
    data.folderAccess = data.folderAccess?.map((access) =>
      access.folder === folder ? { ...access, state: "allowed" } : access,
    );
  });
}

describe("a project in a folder macOS protects", () => {
  it("asks macOS only when the user chooses to, from the home page", async () => {
    const data = inDesktop("not_requested");
    const api = allowing(data);
    const request = vi.spyOn(api, "requestFolderAccess");
    renderApp(data, "zh", api, "home");
    const hint = await screen.findByText("这里的文件和 README 要等 macOS 允许后才读取");
    expect(screen.getByText("在「桌面」中")).toBeTruthy();
    expect(request).not.toHaveBeenCalled();

    fireEvent.click(within(hint.parentElement!).getByRole("button", { name: "授权读取 ›" }));
    await waitFor(() => expect(request).toHaveBeenCalledWith("desktop"));
    // Once macOS answered, the folder is read like any other and nothing is asked for.
    await waitFor(() => expect(screen.queryByText("在「桌面」中")).toBeNull());
  });

  it("explains on its page and continues to macOS's question with one button", async () => {
    const data = inDesktop("not_requested");
    const api = allowing(data);
    const request = vi.spyOn(api, "requestFolderAccess");
    renderApp(data, "zh", api);
    await openProject("storefront");
    const notice = await screen.findByRole("region", { name: "这个项目在「桌面」里" });
    expect(
      within(notice)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["继续"]);
    fireEvent.click(within(notice).getByRole("button", { name: "继续" }));
    await waitFor(() => expect(request).toHaveBeenCalledWith("desktop"));
    await waitFor(() => expect(screen.queryByRole("region", { name: "这个项目在「桌面」里" })).toBeNull());
  });

  it("sends the user to System Settings once macOS refused, as it never asks again", async () => {
    const data = inDesktop("denied");
    const api = createFakeApi(data);
    const request = vi.spyOn(api, "requestFolderAccess");
    const settings = vi.spyOn(api, "openPrivacySettings");
    renderApp(data, "zh", api);
    await openProject("storefront");
    const notice = await screen.findByRole("region", { name: "macOS 没有允许 Catch 访问「桌面」" });
    fireEvent.click(within(notice).getByRole("button", { name: "打开系统设置" }));
    await waitFor(() => expect(settings).toHaveBeenCalled());
    expect(request).not.toHaveBeenCalled();
  });

  it("follows an answer changed in System Settings once the user comes back to Catch", async () => {
    const data = inDesktop("denied");
    const api = createFakeApi(data);
    const artifacts = vi.spyOn(api, "listArtifacts");
    renderApp(data, "zh", api, "home");
    await screen.findByText("macOS 未允许 Catch 读取这里的文件");
    const read = artifacts.mock.calls.length;

    // Turned on in System Settings: nothing Catch stores changes, so only coming back tells it.
    data.folderAccess = data.folderAccess?.map((access) => ({ ...access, state: "allowed" }));
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText("macOS 未允许 Catch 读取这里的文件")).toBeNull());
    await waitFor(() => expect(artifacts.mock.calls.length).toBeGreaterThan(read));
  });
});
