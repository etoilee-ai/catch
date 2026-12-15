import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TerminalCommand, TerminalCommandState } from "../src/api";
import { testData } from "./fixture";
import { openLibrarySettings, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

// Exercise the dormant controls independently of their visibility in the product.
vi.mock("../src/features/settings/TerminalCommandSettings", async (original) => ({
  ...(await original<typeof import("../src/features/settings/TerminalCommandSettings")>()),
  showTerminalCommand: true,
}));

// The system WebView's user agent says which platform runs; tests choose it here instead.
const platform = vi.hoisted(() => ({ windows: false }));
vi.mock("../src/lib/platform", () => ({
  get isMac() {
    return !platform.windows;
  },
  get isWindows() {
    return platform.windows;
  },
}));

afterEach(() => {
  cleanup();
  platform.windows = false;
});

const link = "/usr/local/bin/catch-dev";
const bin = "/Users/dev/AppData/Local/Catch Dev/bin";

/** A build that carries its command, which is in the state given where `location` puts it. */
function carrying(
  state: TerminalCommandState,
  location = link,
): FakeData & { terminalCommand: TerminalCommand } {
  return { ...testData, terminalCommand: { command: "catch-dev", cli_included: true, location, state } };
}

async function openTerminalCommand() {
  openLibrarySettings();
  return screen.findByRole("list", { name: "终端命令" });
}

describe("the terminal command in the command line settings", () => {
  it("adds the command to PATH on request, then removes it", async () => {
    const data = carrying({ kind: "absent", needs_admin: true });
    let api = afterWrite(createFakeApi(data), "addTerminalCommand", () => {
      data.terminalCommand = { ...data.terminalCommand, state: { kind: "added" } };
    });
    api = afterWrite(api, "removeTerminalCommand", () => {
      data.terminalCommand = { ...data.terminalCommand, state: { kind: "absent", needs_admin: true } };
    });
    renderApp(data, "zh", api);
    const card = await openTerminalCommand();
    expect(within(card).getByText(link)).toBeTruthy();
    expect(within(card).getByText("未加入")).toBeTruthy();
    const add = within(card).getByRole("button", { name: "把 catch-dev 加入 PATH" });
    expect(document.getElementById(add.getAttribute("aria-describedby")!)?.textContent).toBe(
      "加入时 macOS 会要你输入管理员密码",
    );
    expect(
      screen.getByText(
        "加入后，任何终端里都能直接运行 catch-dev。删除 Catch 前先在这里移除 Catch 加的链接，否则它会留在 /usr/local/bin。",
      ),
    ).toBeTruthy();

    fireEvent.click(add);
    await waitFor(() => expect(within(card).getByText("已加入")).toBeTruthy());
    expect(within(card).queryByText("加入时 macOS 会要你输入管理员密码")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "从 PATH 移除 catch-dev" }));
    await waitFor(() => expect(within(card).getByText("未加入")).toBeTruthy());
    expect(api.callsOf("addTerminalCommand")).toEqual([[]]);
    expect(api.callsOf("removeTerminalCommand")).toEqual([[]]);
  });

  it("leaves the user's own link and something else of the command's name alone", async () => {
    const theirs = carrying({ kind: "theirs" });
    renderApp(theirs, "zh", createFakeApi(theirs));
    let card = await openTerminalCommand();
    expect(within(card).getByText("已加入")).toBeTruthy();
    expect(within(card).getByText("这个链接是你自己建的，Catch 不会移除它")).toBeTruthy();
    expect(within(card).queryByRole("button")).toBeNull();
    // Nothing here removes the user's link, so the sentence below asks only about Catch's.
    expect(
      screen.getByText(
        "加入后，任何终端里都能直接运行 catch-dev。删除 Catch 前先在这里移除 Catch 加的链接，否则它会留在 /usr/local/bin。",
      ),
    ).toBeTruthy();
    cleanup();

    const taken = carrying({ kind: "taken" });
    const api = createFakeApi(taken);
    renderApp(taken, "zh", api);
    card = await openTerminalCommand();
    expect(
      within(card).getByText("这里已有一个 catch-dev，不是 Catch 的，Catch 不会替换它；移走后可以加入"),
    ).toBeTruthy();
    expect(within(card).queryByRole("button", { name: /加入 PATH/ })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "在 Finder 中显示：已有的 catch-dev" }));
    await waitFor(() => expect(api.callsOf("revealTerminalCommand")).toEqual([[]]));
    expect(api.callsOf("addTerminalCommand")).toEqual([]);
  });

  it("repairs Catch's link after the app moved", async () => {
    const data = carrying({ kind: "moved", needs_admin: true });
    const api = afterWrite(createFakeApi(data), "addTerminalCommand", () => {
      data.terminalCommand = { ...data.terminalCommand, state: { kind: "added" } };
    });
    renderApp(data, "zh", api);
    const card = await openTerminalCommand();
    expect(within(card).getByText("需要修复")).toBeTruthy();
    expect(
      within(card).getByText("Catch 换了位置，这个链接还指向原来的地方；修复时 macOS 会要你输入管理员密码"),
    ).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "修复 PATH 里的 catch-dev" }));
    await waitFor(() => expect(within(card).getByText("已加入")).toBeTruthy());
    expect(api.callsOf("addTerminalCommand")).toEqual([[]]);
  });

  it("says on Windows that the folder goes into the user's Path, which new terminals read", async () => {
    platform.windows = true;
    const data = carrying({ kind: "theirs" }, bin);
    renderApp(data, "zh", createFakeApi(data));
    const card = await openTerminalCommand();
    expect(within(card).getByText("~/AppData/Local/Catch Dev/bin")).toBeTruthy();
    expect(within(card).getByText("这个 Path 条目是你自己加的，Catch 不会移除它")).toBeTruthy();
    // The uninstaller removes only what Catch added, so beside the user's own entry the promise
    // must not reach it.
    expect(
      screen.getByText(
        "加入后，新打开的终端和 Agent 都能直接运行 catch-dev，已经打开的要重新打开。卸载 Catch 时会移除 Catch 加的条目。",
      ),
    ).toBeTruthy();
  });

  it("says why a change failed in Catch's words, with the system's behind 「详情」", async () => {
    const data = carrying({ kind: "absent", needs_admin: false });
    const api = createFakeApi(data);
    vi.spyOn(api, "addTerminalCommand")
      .mockRejectedValueOnce({
        kind: "terminal_command_failed",
        path: link,
        detail: "Permission denied (os error 13)",
      })
      .mockRejectedValueOnce({ kind: "terminal_command_changed", path: link });
    renderApp(data, "zh", api);
    const card = await openTerminalCommand();
    const add = within(card).getByRole("button", { name: "把 catch-dev 加入 PATH" });
    fireEvent.click(add);
    expect(
      await within(card).findByText(`没能加入 PATH：无法读写 ${link}。请检查它是否存在、能否访问后再试。`),
    ).toBeTruthy();
    expectTechnicalDetails("Permission denied (os error 13)", card);

    fireEvent.click(add);
    expect(
      await within(card).findByText(`没能加入 PATH：${link} 在读取之后变了，Catch 没有改动它。`),
    ).toBeTruthy();
    expect(within(card).getByText("未加入")).toBeTruthy();
  });

  it("offers nothing to change where it cannot be read, and reads it again on request", async () => {
    const data = carrying({
      kind: "unreadable",
      path: "/Users/dev/Library/Application Support/catch-dev/terminal-command.json",
      detail: "Permission denied (os error 13)",
    });
    renderApp(data, "zh", createFakeApi(data));
    const card = await openTerminalCommand();
    expect(
      within(card).getByText(
        "读不到 ~/Library/Application Support/catch-dev/terminal-command.json，Catch 不会改动它；检查它的权限后重试",
      ),
    ).toBeTruthy();
    expectTechnicalDetails("Permission denied (os error 13)", card);
    expect(within(card).queryByRole("button", { name: /PATH/ })).toBeNull();

    data.terminalCommand = { ...data.terminalCommand, state: { kind: "added" } };
    fireEvent.click(within(card).getByRole("button", { name: "重新读取 catch-dev 的状态" }));
    await waitFor(() => expect(within(card).getByText("已加入")).toBeTruthy());
  });

  it("offers no terminal controls in a build without the command", async () => {
    const api = createFakeApi(testData);
    const read = vi.spyOn(api, "terminalCommand");
    renderApp(testData, "zh", api);
    openLibrarySettings();
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(screen.queryByRole("list", { name: "终端命令" })).toBeNull();
    expect(screen.queryByRole("button", { name: /PATH/ })).toBeNull();
  });
});
