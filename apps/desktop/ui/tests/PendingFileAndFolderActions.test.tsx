import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { FileActions } from "../src/features/projects/conversation/FileActions";
import { FolderHint, FolderNotice, FolderStep } from "../src/widgets/FolderAccess";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

it.each([FolderHint, FolderNotice, FolderStep])(
  "guards opening System Settings and keeps focus in %s",
  async (Component) => {
    const api = createFakeApi(testData);
    const answer = deferred<void>();
    const open = vi.spyOn(api, "openPrivacySettings").mockReturnValueOnce(answer.promise);
    renderWithProviders(<Component access={{ folder: "downloads", state: "denied", project_ids: [] }} />, {
      api,
    });
    const button = screen.getByRole("button", { name: /^打开系统设置/ });
    button.focus();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);
    expect(open).toHaveBeenCalledTimes(1);
    answer.reject(new Error("settings unavailable"));
    await screen.findByText(/没能打开系统设置/);
    await waitFor(() => expect(button.getAttribute("aria-busy")).not.toBe("true"));
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/没能打开系统设置/)).toBeNull());
  },
);

it("keeps the macOS permission explanation and focus while guarding repeated requests", async () => {
  const api = createFakeApi(testData);
  const answer = deferred<void>();
  const request = vi.spyOn(api, "requestFolderAccess").mockReturnValue(answer.promise);
  renderWithProviders(
    <FolderStep access={{ folder: "downloads", state: "not_requested", project_ids: [] }} />,
    { api },
  );
  const button = screen.getByRole("button", { name: "继续" });
  button.focus();
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByRole("button", { name: "正在等 macOS 的回答…" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect((button as HTMLButtonElement).disabled).toBe(false);
  expect(document.activeElement).toBe(button);
  expect(request).toHaveBeenCalledTimes(1);
  answer.resolve();
  await screen.findByRole("button", { name: "继续" });
});

it.each(["在文件夹中显示", "查看 Git 历史"])(
  "marks a file menu busy for %s and restores it after failure",
  async (action) => {
    const api = createFakeApi(testData);
    const answer = deferred<never>();
    const call = vi
      .spyOn(api, action === "查看 Git 历史" ? "chatFileHistory" : "chatRevealFile")
      .mockReturnValueOnce(answer.promise);
    const path = "/w/src/app.ts";
    renderWithProviders(
      <FileActions path={path} scope={{ agent: "codex", sessionId: "s1", runtimeId: "r1" }} />,
      { api },
    );
    const trigger = screen.getByRole("button", { name: `${path} 的文件操作` });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: action }));
    await waitFor(() => expect(trigger.getAttribute("aria-busy")).toBe("true"));
    expect((trigger as HTMLButtonElement).disabled).toBe(false);
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
    answer.reject(new Error("file unavailable"));
    await waitFor(() => expect(trigger.getAttribute("aria-busy")).not.toBe("true"));
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("menuitem", { name: action }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  },
);
