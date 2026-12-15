import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Excluded } from "../src/api";
import { testData } from "./fixture";
import { leaveSettings, openSourceSettings, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

const storefront = "/Users/dev/work/storefront";
// Paths are written from the home directory as ~.
const shown = "~/work/storefront";

/**
 * The user picks `picked` in the system's dialog. As the engine answers: 2 conversations ran there,
 * and excluding it stores `storefront`, without a trailing separator, and deletes them.
 */
function picking(picked: string, fields: Partial<FakeData> = {}): FakeData {
  return {
    ...testData,
    pickedDirectory: picked,
    conversationsUnder: { [picked]: 2 },
    excluded: { [picked]: { dir: storefront, deleted: 2 } },
    ...fields,
  };
}

/** The fake over `data`, whose list holds or drops a directory once it is excluded or included. */
function excluding(data: FakeData) {
  const api = afterWrite(createFakeApi(data), "excludeDir", (dir) => {
    data.excludedDirs = [...data.excludedDirs, data.excluded![dir]!.dir];
  });
  return afterWrite(api, "includeDir", (dir) => {
    data.excludedDirs = data.excludedDirs.filter((each) => each !== dir);
  });
}

describe("excluded directories", () => {
  it("says before excluding that damaged data files a restore kept are deleted too", async () => {
    const data = picking(`${storefront}/`, { damagedCopies: true });
    renderApp(data, "zh", createFakeApi(data));
    openSourceSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加" }));
    const confirm = await screen.findByRole("alertdialog", { name: `不再读取 ${shown}/？` });
    expect(
      within(confirm).getByText("恢复备份时保留的损坏数据文件也会一并删除，其中可能有其他项目的对话。"),
    ).toBeTruthy();
    expect(confirm.getAttribute("aria-describedby")).toBe("exclude-body exclude-damaged");
  });

  it("names the damaged-files check, not the count, when only that check fails", async () => {
    const data = picking(`${storefront}/`);
    renderApp(
      data,
      "zh",
      createFakeApi(data, {
        damagedCopiesKept: () =>
          Promise.reject({ kind: "failed", message: "Permission denied", retryable: false }),
      }),
    );
    openSourceSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加" }));
    expect(
      await screen.findByText(
        "查不了恢复备份时保留的损坏数据文件（Catch 数据目录里的 damaged 文件夹）。请确认 Catch 能读取它的数据目录后再试。",
      ),
    ).toBeTruthy();
    expectTechnicalDetails("Permission denied");
    expect(screen.queryByText(/^数不出这个目录里的会话/)).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("tells the user how many sessions excluding deletes before doing it", async () => {
    const data = picking(`${storefront}/`);
    const api = excluding(data);
    renderApp(data, "zh", api);
    openSourceSettings();
    expect(await screen.findByText("还没有排除任何目录")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    const confirm = await screen.findByRole("alertdialog", { name: `不再读取 ${shown}/？` });
    expect(
      within(confirm).getByText(
        "将从 Catch 删除在这里及其子目录发起的 2 个会话。无法恢复；Agent 自己的会话文件不受影响。",
      ),
    ).toBeTruthy();

    // The count is asked for the directory as picked, before anything is deleted.
    expect(api.callsOf("conversationsUnder")).toEqual([[`${storefront}/`]]);
    expect(api.callsOf("excludeDir")).toEqual([]);

    fireEvent.click(within(confirm).getByRole("button", { name: "排除并删除" }));
    // The note names the directory as the engine stored it, as the list does.
    expect(await screen.findByText(`已不再读取 ${shown}，删除了 2 个会话`)).toBeTruthy();
    expect(api.callsOf("excludeDir")).toEqual([[`${storefront}/`]]);
    const list = await screen.findByRole("list", { name: "不读取的目录" });
    expect(within(list).getByText(shown)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("changes nothing when the user cancels the dialog or the confirmation", async () => {
    const data = picking(storefront, { pickedDirectory: undefined });
    const api = createFakeApi(data);
    renderApp(data, "zh", api);
    openSourceSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加" }));
    expect(await screen.findByRole("button", { name: "添加" })).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    data.pickedDirectory = storefront;
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.callsOf("excludeDir")).toEqual([]);
    expect(screen.getByText("还没有排除任何目录")).toBeTruthy();
  });

  it("says why a change was refused and tries it again when asked", async () => {
    const refused = { kind: "failed", message: "catch sync 正在写入数据，等它结束后再改。" };
    const data = picking(storefront, { writeFailure: refused });
    const api = excluding(data);
    renderApp(data, "zh", api);
    openSourceSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "排除并删除" }));
    expect(await screen.findByText(`没能排除 ${shown}。请重试。`)).toBeTruthy();

    expect(screen.getByText("还没有排除任何目录")).toBeTruthy();

    data.writeFailure = undefined;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText(`已不再读取 ${shown}，删除了 2 个会话`)).toBeTruthy();
    expect(api.callsOf("excludeDir")).toEqual([[storefront], [storefront]]);
  });

  it("shows how an exclusion ended after the user left settings while it ran", async () => {
    const data = picking(storefront);
    let finish: (outcome: Excluded | { error: unknown }) => void = () => {};
    const excludeDir = vi.fn<(dir: string) => Promise<Excluded>>(
      () =>
        new Promise<Excluded>((resolve, reject) => {
          finish = (outcome) => ("error" in outcome ? reject(outcome.error) : resolve(outcome));
        }),
    );
    renderApp(data, "zh", createFakeApi(data, { excludeDir }));
    openSourceSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "排除并删除" }),
    );
    expect(await screen.findByText(`正在排除 ${shown}`)).toBeTruthy();

    // Leaving settings unmounts it; it mounts afresh on the way back.
    leaveSettings();
    openSourceSettings();
    expect(await screen.findByText(`正在排除 ${shown}`)).toBeTruthy();
    leaveSettings();
    finish({ error: { kind: "failed", message: "disk full" } });
    openSourceSettings();
    expect(await screen.findByText(`没能排除 ${shown}。请重试。`)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(excludeDir).toHaveBeenCalledTimes(2));
    leaveSettings();
    finish({ dir: storefront, deleted: 2 });
    openSourceSettings();
    expect(await screen.findByText(`已不再读取 ${shown}，删除了 2 个会话`)).toBeTruthy();
  });

  it("lets one change run at a time and says which one runs", async () => {
    const billing = "/Users/dev/work/billing";
    const data = picking(storefront, { excludedDirs: [billing] });
    let excluded: (outcome: Excluded) => void = () => {};
    let included: () => void = () => {};
    const excludeDir = vi.fn<(dir: string) => Promise<Excluded>>(
      () => new Promise((resolve) => (excluded = resolve)),
    );
    const includeDir = vi.fn<(dir: string) => Promise<void>>(
      () => new Promise((resolve) => (included = resolve)),
    );
    renderApp(data, "zh", createFakeApi(data, { excludeDir, includeDir }));
    openSourceSettings();
    const remove = await screen.findByRole("button", { name: `移除 ${billing}` });

    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "排除并删除" }),
    );
    expect(await screen.findByText(`正在排除 ${shown}`)).toBeTruthy();
    expect(remove).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "添加" })).toHaveProperty("disabled", true);
    expect(remove.getAttribute("aria-describedby")).toBe("exclusions-changing");

    await waitFor(() => expect(excludeDir).toHaveBeenCalled());
    act(() => excluded({ dir: storefront, deleted: 2 }));
    await waitFor(() => expect(remove).toHaveProperty("disabled", false));

    fireEvent.click(remove);
    expect(await screen.findByText("正在移除 ~/work/billing")).toBeTruthy();
    expect(screen.getByRole("button", { name: "添加" })).toHaveProperty("disabled", true);
    await waitFor(() => expect(includeDir).toHaveBeenCalled());
    act(() => included());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "添加" })).toHaveProperty("disabled", false),
    );
  });

  it("keeps an exclusion's outcome however long the user stays away", async () => {
    const data = picking(storefront);
    renderApp(data, "zh", excluding(data));
    openSourceSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "排除并删除" }),
    );
    const excluded = `已不再读取 ${shown}，删除了 2 个会话`;
    expect(await screen.findByText(excluded)).toBeTruthy();

    // Leaving settings is when cached results start to age.
    vi.useFakeTimers();
    try {
      leaveSettings();
      act(() => vi.advanceTimersByTime(6 * 60_000));
    } finally {
      vi.useRealTimers();
    }
    openSourceSettings();
    expect(await screen.findByText(excluded)).toBeTruthy();
  });

  it("keeps the list last read when a refresh fails, saying why and offering a retry", async () => {
    const data: FakeData = { ...testData, excludedDirs: [storefront] };
    const api = createFakeApi(data);
    const excludedDirs = vi.spyOn(api, "excludedDirs");
    renderApp(data, "zh", api);
    openSourceSettings();
    const list = await screen.findByRole("list", { name: "不读取的目录" });

    excludedDirs.mockRejectedValueOnce({ kind: "failed", message: "database is locked" });
    act(() => api.announce({ edits: true }));
    const problem = "排除的目录没能刷新，下面是上次读到的。请重试。";
    expect(await screen.findByText(problem)).toBeTruthy();
    expect(within(list).getByText(shown)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByText(problem)).toBeNull());
  });

  it("stops saying a directory is no longer read once it is removed", async () => {
    const data = picking(`${storefront}/`);
    const api = excluding(data);
    renderApp(data, "zh", api);
    openSourceSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "排除并删除" }));
    // The engine stores the directory without the separator the user's path ends in, and the list
    // removes it as stored.
    const excluded = `已不再读取 ${shown}，删除了 2 个会话`;
    expect(await screen.findByText(excluded)).toBeTruthy();

    const list = await screen.findByRole("list", { name: "不读取的目录" });
    fireEvent.click(within(list).getByRole("button", { name: `移除 ${storefront}` }));
    expect(await screen.findByText("还没有排除任何目录")).toBeTruthy();
    expect(screen.queryByText(excluded)).toBeNull();
    expect(api.callsOf("includeDir")).toEqual([[storefront]]);
  });

  it("reads a removed directory's sessions again", async () => {
    const data: FakeData = { ...testData, excludedDirs: [storefront] };
    const api = excluding(data);
    renderApp(data, "zh", api);
    openSourceSettings();
    const list = await screen.findByRole("list", { name: "不读取的目录" });
    fireEvent.click(within(list).getByRole("button", { name: `移除 ${storefront}` }));
    expect(await screen.findByText("还没有排除任何目录")).toBeTruthy();
    expect(api.callsOf("includeDir")).toEqual([[storefront]]);
  });
});
