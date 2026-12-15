import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatHistoryResponse_Serialize } from "@catch/bindings";
import { devServerClient } from "../dev-server";
import { files, titles } from "./conversation";
import { contentPort, control, expect, homeDir, test } from "./test";

test("an already indexed search result locates a prompt after a replay replaces its physical row", async ({
  page,
}) => {
  const file = join(await homeDir(), files.references);
  const rows = (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const prompt = rows.find((record) => record.turnPosition);
  const text = prompt.message.content[0].text as string;
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索内容" }).fill("现在读会话文件的代码在哪");
  const result = page.getByRole("button", { name: /^现在读会话文件的代码在哪/ });
  await expect(result).toBeVisible();
  // Hold the already displayed index hit while the source transcript acquires its replay.
  await control({ method: "search", hold: true });
  try {
    await appendFile(file, JSON.stringify({ ...prompt, parentUuid: null }) + "\n");
    const api = devServerClient(contentPort);
    await expect
      .poll(async () => {
        const response = (await api.call("chatHistory", {
          agent: "claude-code",
          sessionId: prompt.sessionId,
          branchId: null,
          knownRevision: null,
        })) as ChatHistoryResponse_Serialize;
        return (
          response.kind === "changed" &&
          response.history.entries.some((entry) => entry.source_aliases?.length)
        );
      })
      .toBe(true);
    await result.click();
    await expect(page.locator("[data-prompt-target]")).toContainText(text);
    await expect(page.locator("[data-prompt-target]")).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".transcript").getByText(text, { exact: true })).toHaveCount(1);
    await expect(page.getByText("原提示词已无法定位，可以继续查看这段对话。")).toHaveCount(0);
  } finally {
    await control({ method: "search" });
  }
});

test("project search locates an unmounted input, pulses briefly and relocates on another click", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索对话" }).fill("第 3 轮");
  const result = page.getByRole("button", { name: new RegExp(`^${titles.long}`) });
  await expect(result).toContainText("1 处");
  await result.click();
  const target = page.locator("[data-prompt-target]");
  await expect(target).toContainText("第 3 轮：继续改，跑一下测试。");
  await expect(target).toBeInViewport({ ratio: 1 });
  await expect(target.locator(".message")).toHaveCSS("animation-name", "source-target-pulse", {
    pseudo: "after",
  });
  await expect(target).toHaveCount(0, { timeout: 5_000 });
  const transcript = page.locator(".transcript");
  await transcript.evaluate((element) => {
    const view = element as unknown as { scrollTop: number; scrollHeight: number };
    view.scrollTop = view.scrollHeight;
  });
  await expect(transcript.getByText("第 23 轮改好了。", { exact: true })).toBeInViewport();
  await result.click();
  await expect(target).toContainText("第 3 轮：继续改，跑一下测试。");
  await expect(target).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "在对话中查找" }).click();
  const find = page.getByRole("searchbox", { name: "在对话中查找" });
  await find.fill("第 23 轮");
  await expect(page.locator("[data-find-match]")).toBeInViewport();
  await result.click();
  await expect(find).toHaveCount(0);
  await expect(target).toContainText("第 3 轮：继续改，跑一下测试。");
  await expect(target).toBeInViewport({ ratio: 1 });
});

test("project search enters the matching child and returns to its main conversation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索对话" }).fill("运行 npm test 验证旧格式");
  await page.getByRole("button", { name: new RegExp(`^${titles.streaming}`) }).click();
  const target = page.locator("[data-prompt-target]");
  await expect(page.locator('[aria-current="location"]')).toHaveText("子会话 流式读取测试结果");
  await expect(target).toContainText("运行 npm test 验证旧格式");
  await expect(target).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "返回主会话" }).click();
  await expect(page.locator(".transcript").getByText(/^把 Codex 会话文件的读取改成逐行流式/)).toBeVisible();
  await expect(page.getByText("原提示词已无法定位，可以继续查看这段对话。")).toHaveCount(0);
  await expect(page.locator('[aria-current="location"]')).toHaveCount(0);
});

test("global prompt search opens its selected record in a long conversation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索内容" }).fill("第 3 轮");
  await page.getByRole("button", { name: /^第 3 轮：继续改/ }).click();
  const target = page.locator("[data-prompt-target]");
  await expect(target).toContainText("第 3 轮：继续改，跑一下测试。");
  await expect(target).toBeInViewport({ ratio: 1 });
});
