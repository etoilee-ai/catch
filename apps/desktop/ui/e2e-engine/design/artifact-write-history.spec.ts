import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { settled } from "../support/settle";
import { expect, test, control, homeDir } from "./test";

const title = "Catch Playground MVP 产品需求文档";

for (const [prompt, reducedMotion] of [
  ["数据源可能还有其他 agent，不一定只有 claude code 和 codex", "no-preference"],
  ["请你以产品经理的视角，输出成一份成文的、严格的、正式的 PRD", "reduce"],
] as const) {
  test(`opens the particular recorded write for ${prompt}`, async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: reducedMotion === "reduce" ? 790 : 540 });
    await page.emulateMedia({ reducedMotion });
    await page.goto("/");
    await page.getByRole("button", { name: "资料", exact: true }).click();
    await page.getByRole("button", { name: title, exact: true }).click();
    const preview = page.getByRole("region", { name: "资料预览" });
    const trigger = preview.getByRole("button", { name: "修改记录", exact: true });
    await expect(trigger).toBeVisible();
    await trigger.click();
    const history = preview.getByRole("region", { name: "修改记录" });
    await expect(trigger).toHaveAttribute("aria-pressed", "true");
    await expect(trigger).toContainText("2");
    await expect(history.locator(".artifact-change-title")).toHaveCount(0);
    await expect(history.locator(".artifact-change-day")).toHaveCount(1);
    await expect(history.getByText("当时的提问")).toHaveCount(2);
    const group = history.locator(".artifact-change").filter({ hasText: prompt });
    const record = group.locator("[data-write-source]");
    await group.getByRole("button", { name: /查看变更/ }).click();
    await expect(group.locator(".artifact-diff")).toContainText("Claude Code 和 Codex");
    await expect(group.locator(".artifact-diff-hunk > div").first()).toBeInViewport();
    if (reducedMotion === "no-preference") {
      await expect(group.getByText("+1", { exact: true })).toBeVisible();
      await expect(group.getByText("−1", { exact: true })).toBeVisible();
      await expect(group.locator(".artifact-diff")).toContainText("同时用两个以上 Agent");
    }
    // Let the transcript reach its initial scroll limit before the project cards add height.
    await control({ method: "listArtifacts", hold: true });
    await record.click();
    await expect(page.getByRole("region", { name: "对话", exact: true })).toBeVisible();
    const summary = page.locator("[data-prompt-target] > .message-tool > summary");
    await expect(summary).toBeInViewport({ ratio: 1 });
    await expect(summary).toContainText("PRD.md");
    const pane = page.locator(".transcript");
    let previous: number | undefined;
    await expect
      .poll(async () => {
        const top = await pane.evaluate((node) => (node as unknown as { scrollTop: number }).scrollTop);
        const stable = top === previous;
        previous = top;
        return stable;
      })
      .toBe(true);
    await expect(pane.locator(".message-artifact")).toHaveCount(0);
    await control({ method: "listArtifacts" });
    await settled(page);
    await expect
      .poll(async () => {
        const box = await pane.boundingBox();
        const line = await summary.boundingBox();
        return box && line ? Math.abs((line.y - box.y) / box.height - 1 / 3) : Infinity;
      })
      .toBeLessThan(0.02);
    await expect
      .poll(() =>
        summary.evaluate((element) => {
          const browser = globalThis as unknown as {
            getComputedStyle(
              element: unknown,
              pseudo: string,
            ): { animationName: string; borderTopStyle: string };
          };
          const style = browser.getComputedStyle(element, "::after");
          return [style.borderTopStyle, style.animationName];
        }),
      )
      .toEqual(["solid", reducedMotion === "reduce" ? "none" : "source-target-pulse"]);
    await expect(page.getByText("这份资料已无法定位", { exact: false })).toHaveCount(0);
    await page.getByRole("button", { name: "返回资料", exact: true }).click();
    await expect(preview).toBeVisible();
    await expect(record).toBeFocused();
    await expect(record).toBeInViewport();
    await expect(group.getByText("上次查看")).toBeVisible();
    await expect(group.locator(".artifact-diff")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(history).toHaveCount(0);
    await expect(preview).toBeVisible();
    await expect(trigger).toBeFocused();
  });
}

test("a newly created artifact keeps its source conversation without a history entry", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "资料", exact: true }).click();
  await page.getByRole("button", { name: "Codex 适配器流式读取方案", exact: true }).click();
  const preview = page.getByRole("region", { name: "资料预览" });
  await expect(preview.getByText("来源对话", { exact: true })).toBeVisible();
  await expect(preview.getByRole("button", { name: "打开关联会话" })).toBeVisible();
  await expect(preview.getByLabel("正在读取修改记录")).toHaveCount(0);
  await expect(preview.getByRole("button", { name: "修改记录", exact: true })).toHaveCount(0);
});

test("a history read failure preserves the document and can be retried", async ({ page }) => {
  await control({
    method: "artifactHistory",
    error: { kind: "failed", message: "Database read failed", retryable: false },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "资料", exact: true }).click();
  await page.getByRole("button", { name: title, exact: true }).click();
  const preview = page.getByRole("region", { name: "资料预览" });
  await expect(preview.getByRole("alert")).toContainText("读不到这份资料的修改记录");
  await expect(preview.getByRole("heading", { name: "1. 背景", exact: true })).toBeVisible();
  await expect(preview.getByText("Database read failed", { exact: true })).toHaveCount(0);
  await preview.getByRole("button", { name: "详情", exact: true }).click();
  await expect(preview.getByText("Database read failed", { exact: true })).toBeVisible();
  await control({ method: "artifactHistory" });
  await preview.getByRole("button", { name: "重试", exact: true }).click();
  await expect(preview.getByRole("button", { name: "修改记录", exact: true })).toBeVisible();
});

test("failed patch previews leave conversation links usable and retry in place", async ({ page }) => {
  await control({
    method: "artifactChanges",
    error: { kind: "failed", message: "Read error", retryable: false },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "资料", exact: true }).click();
  await page.getByRole("button", { name: title, exact: true }).click();
  await page.getByRole("button", { name: "修改记录", exact: true }).click();
  const history = page.getByRole("region", { name: "修改记录" });
  await expect(history.getByRole("alert")).toContainText("读不到变更内容");
  await expect(history.getByRole("button", { name: /查看原对话/ })).toHaveCount(2);
  await expect(history.getByText("Read error", { exact: true })).toHaveCount(0);
  await control({ method: "artifactChanges" });
  await history.getByRole("button", { name: "重试", exact: true }).click();
  await expect(history.getByRole("button", { name: /查看变更/ })).toHaveCount(2);
});

test("switches between document and history and dismisses details before the view", async ({ page }) => {
  const path = join(await homeDir(), "Downloads/示例/client/catch-playground/docs/PRD.md");
  const content = await readFile(path, "utf8");
  try {
    await writeFile(path, content + "\n\n" + "正文段落。\n\n".repeat(40));
    await page.setViewportSize({ width: 720, height: 490 });
    await page.goto("/");
    await page.getByRole("button", { name: "资料", exact: true }).click();
    await page.getByRole("button", { name: title, exact: true }).click();
    const preview = page.getByRole("region", { name: "资料预览" });
    const document = preview.getByRole("heading", { name: "1. 背景", exact: true });
    await expect(document).toBeVisible();
    const body = preview.locator(".preview-body");
    await expect(preview.getByRole("combobox", { name: "目录" })).toBeVisible();
    const top = await body.evaluate((node) => {
      const view = node as unknown as { scrollTop: number; scrollHeight: number };
      view.scrollTop = view.scrollHeight;
      return view.scrollTop;
    });
    expect(top).toBeGreaterThan(0);
    await preview.getByRole("button", { name: "修改记录", exact: true }).click();
    await expect(document).toBeHidden();
    const info = preview.getByRole("button", { name: "记录范围" });
    await info.click();
    await expect(preview.getByText("2 次写入 · 1 个对话")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(info).toHaveAttribute("aria-expanded", "false");
    const history = preview.getByRole("region", { name: "修改记录" });
    await history.getByRole("button", { name: /查看变更.*修改/ }).click();
    await expect(history.locator(".artifact-diff-source")).toBeVisible();
    await preview.getByRole("button", { name: "预览", exact: true }).click();
    await expect(document).toBeVisible();
    await expect(history).toHaveCount(0);
    await expect
      .poll(() => body.evaluate((node) => (node as unknown as { scrollTop: number }).scrollTop))
      .toBe(top);
  } finally {
    await writeFile(path, content);
  }
});
