import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { call, expect, startOver, test } from "./test";
import { openStreamingConversation, codexSessions, streamingAgent } from "./sample";
import { commandCopyStandIn } from "./command-copy-native";

test("wraps narrow code, copies literal lines and keeps tools out of search", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await commandCopyStandIn(page, "failed");
  const [, relative] = (await call("libraryConversation", {
    agent: streamingAgent,
    sessionId: codexSessions.streaming,
  })) as [string, string];
  const root = (await call("markdownLibrary")) as string;
  await call("setMarkdownGeneration", { enabled: false });
  const code = 'const text = "' + "literal ".repeat(24) + '";\n  // <a> & b\n';
  const md = "~~~ts\n" + code + "~~~\n\n~~~\nplain\n~~~\n";
  await writeFile(join(root, relative), md);
  await page.setViewportSize({ width: 480, height: 720 });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  const wrap = page.getByRole("button", { name: "自动换行" });
  await expect(wrap).toHaveCount(2);
  await expect(page.getByText("TypeScript", { exact: true })).toBeVisible();
  const pre = page.locator(".library-prose pre").first();
  const overflow = () =>
    pre.evaluate((el) => {
      const box = el as unknown as { scrollWidth: number; clientWidth: number };
      return box.scrollWidth - box.clientWidth;
    });
  await expect.poll(overflow).toBe(0);
  await wrap.first().click();
  await expect.poll(overflow).toBeGreaterThan(200);
  await expect(wrap.last()).toHaveAttribute("aria-pressed", "true");
  await wrap.first().click();
  await page.setViewportSize({ width: 1190, height: 720 });
  await expect(wrap.first()).toHaveAttribute("aria-pressed", "true");
  await expect(wrap.last()).toHaveAttribute("aria-pressed", "false");
  await page.setViewportSize({ width: 480, height: 720 });
  const copy = page.getByRole("button", { name: "复制代码" }).first();
  await copy.click();
  await expect(page.locator(".library-prose").getByRole("alert")).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("command-copy-state", "ready"));
  await copy.click();
  await expect(copy).toHaveText("已复制");
  expect(await page.evaluate(() => sessionStorage.getItem("copied-cli-command"))).toBe(code);
  await page.getByRole("button", { name: "在正文中查找", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "在正文中查找" });
  await input.fill("自动换行");
  await expect(page.getByRole("status").filter({ hasText: "无匹配结果" })).toBeVisible();
  await input.fill("literal");
  await expect(page.getByRole("status").filter({ hasText: "1 / 24" })).toBeVisible();
  await input.press("Escape");
  await page.getByRole("button", { name: "专注阅读", exact: true }).click();
  await expect(page.getByRole("button", { name: "下一轮" })).toHaveCount(0);
  await page.getByRole("button", { name: "退出专注" }).click();
  await expect(wrap.first()).toHaveAttribute("aria-pressed", "true");
  expect(await call("libraryBody", { relative })).toBe(md);
});

test("focus keeps the current turn, nests find and restores both panels", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  const outline = page.getByRole("navigation", { name: "会话目录" });
  await page.getByRole("button", { name: "切换会话目录" }).click();
  await expect(outline).toBeVisible();
  const filter = page.getByRole("textbox", { name: "筛选标题或文件名" });
  const enter = page.getByRole("button", { name: "专注阅读", exact: true });
  await enter.click({ timeout: 4000 });
  await expect(filter).toBeHidden();
  await expect(outline).toBeHidden();
  await page.getByRole("button", { name: "下一轮" }).click();
  await expect(page.getByText("第 2 / 2 轮")).toBeVisible();
  await page.getByRole("button", { name: "上一轮" }).click();
  await expect(page.getByText("第 1 / 2 轮")).toBeVisible();
  await page.getByRole("button", { name: "在正文中查找", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "在正文中查找" });
  await input.fill("41 个测试");
  await expect(page.locator(".library-progress")).toBeVisible();
  await input.press("Escape");
  await expect(page.getByRole("button", { name: "退出专注" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(outline).toBeVisible();
  await expect(filter).toBeVisible();
  await expect(enter).toBeFocused();
  await page.getByRole("button", { name: "切换文件列表" }).click();
  await expect(filter).toBeHidden();
  await enter.click();
  await page.getByRole("button", { name: "退出专注" }).click();
  await expect(filter).toBeHidden();
  await expect(outline).toBeVisible();
});

test("keeps the same ordinary Markdown passage through focus reflow in both directions", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  const [, relative] = (await call("libraryConversation", {
    agent: streamingAgent,
    sessionId: codexSessions.streaming,
  })) as [string, string];
  const root = (await call("markdownLibrary")) as string;
  await call("setMarkdownGeneration", { enabled: false });
  const paragraphs = Array.from(
    { length: 72 },
    (_, i) => "Paragraph " + i + ". " + "A document can reflow as its column changes width. ".repeat(6),
  );
  await writeFile(join(root, relative), paragraphs.join("\n\n"));
  await page.setViewportSize({ width: 800, height: 520 });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  const prose = page.locator(".library-prose");
  const rows = prose.locator("p");
  await expect(rows).toHaveCount(72);
  const place = async (i: number) => {
    const target = rows.nth(i);
    const offset = async () => Math.round((await target.boundingBox())!.y - (await prose.boundingBox())!.y);
    await target.evaluate((el) => (el as unknown as { scrollIntoView: () => void }).scrollIntoView());
    await expect.poll(async () => Math.abs(await offset())).toBeLessThan(2);
    return offset;
  };
  const first = await place(18);
  await page.getByRole("button", { name: "专注阅读", exact: true }).click();
  await expect.poll(async () => Math.abs(await first())).toBeLessThan(2);
  const second = await place(38);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "筛选标题或文件名" })).toBeVisible();
  await expect.poll(async () => Math.abs(await second())).toBeLessThan(2);
});
