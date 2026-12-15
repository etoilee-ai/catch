import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { call, expect, startOver, test } from "./test";
import { openStreamingConversation, codexSessions, streamingAgent } from "./sample";
import { commandCopyStandIn } from "./command-copy-native";

async function openSample(page: import("@playwright/test").Page) {
  await startOver({ start: "markdown-library" });
  await commandCopyStandIn(page);
  const [, relative] = (await call("libraryConversation", {
    agent: streamingAgent,
    sessionId: codexSessions.streaming,
  })) as [string, string];
  const root = (await call("markdownLibrary")) as string;
  await call("setMarkdownGeneration", { enabled: false });
  const lines = Array.from({ length: 21 }, (_, i) => "const line" + (i + 1) + " = " + i + ";");
  const source = lines.join("\n") + "\n";
  const emit = (role: string, text: string, stage = "") =>
    "<!-- catch:message " +
    role +
    " 2026-11-17T08:10:00Z " +
    text.length +
    stage +
    " -->\n\n## " +
    (role === "user" ? "User" : "Assistant") +
    "\n\n" +
    text +
    "\n\n";
  const md =
    "<!-- catch:conversation:2 -->\n\n# Notes\n\n" +
    emit("user", "First question") +
    emit("assistant", "~~~ts\n" + source + "~~~", " interim") +
    emit("assistant", "### Summary\n\n~~~ts\n" + lines.slice(0, 20).join("\n") + "\n~~~", " final") +
    emit("user", "Second question") +
    emit("assistant", "~~~ts\n" + source + "~~~") +
    emit("user", "Third question") +
    emit("assistant", "Done.");
  await writeFile(join(root, relative), md);
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await expect(page.locator(".library-author")).toHaveCount(6);
  return { source, md, relative };
}

test("compact code keeps eight lines, exact copy, nested search and full reading", async ({ page }, info) => {
  const { source, md, relative } = await openSample(page);
  const pane = page.locator(".library-prose");
  const folds = pane.locator("details[data-code-fold]");
  await expect(folds).toHaveCount(2);
  const fold = folds.last();
  await expect(fold.locator("summary")).toContainText("展开全部 21 行");
  const preview = pane.locator("[data-code-preview]").last();
  await expect(preview).toBeVisible();
  await preview.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("reader-code-fold.png") });
  expect(await preview.textContent()).toBe(source.split("\n").slice(0, 8).join("\n"));
  await pane.getByRole("button", { name: "复制代码" }).last().click();
  await expect(pane.getByText("已复制", { exact: true }).first()).toBeAttached();
  expect(await page.evaluate(() => sessionStorage.getItem("copied-cli-command"))).toBe(source);
  await fold.locator("summary").click();
  await expect(fold.locator("pre")).toBeVisible();
  await fold.locator("summary").click();
  await page.getByRole("button", { name: "在正文中查找", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "在正文中查找" });
  await input.fill("line1 =");
  await expect(page.getByRole("status").filter({ hasText: "1 / 3" })).toBeVisible();
  await input.fill("line21 =");
  await expect(folds.first().locator("pre")).toBeInViewport();
  await input.press("Enter");
  await expect(fold.locator("pre")).toBeInViewport();
  await page.getByRole("button", { name: "回到查找前" }).click();
  await expect(pane.locator("details[open]")).toHaveCount(0);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  await expect(folds).toHaveCount(0);
  await expect(pane.locator("pre:visible")).toHaveCount(3);
  expect(await call("libraryBody", { relative })).toBe(md);
});

test("focus turn menu jumps over headings, dismisses without leaving focus and works in a narrow window", async ({
  page,
}) => {
  await openSample(page);
  await page.getByRole("button", { name: "专注阅读", exact: true }).click();
  const jump = page.getByRole("button", { name: /跳转到提问/ });
  const menu = page.getByRole("menu", { name: "跳转到提问" });
  await expect(jump).toBeVisible();
  await jump.hover();
  await expect(menu).toBeHidden();
  await jump.locator("svg:first-child").click();
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  await menu.getByText("Third question", { exact: true }).click();
  await expect(jump).toHaveText("第 3 / 3 轮");
  await expect(jump).toBeFocused();
  await expect(menu).toBeHidden();
  await expect(page.locator(".library-prose").getByText("Third question")).toBeInViewport();
  await page.setViewportSize({ width: 390, height: 630 });
  await jump.press("Enter");
  await expect(menu.locator("[aria-current]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(jump).toBeFocused();
  await jump.press("Enter");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(jump).toHaveText("第 1 / 3 轮");
  await expect(page.locator(".library-prose").getByText("First question")).toBeInViewport();
  await jump.getByRole("status").click();
  await page.locator(".library-prose").click({ position: { x: 5, y: 460 } });
  await expect(menu).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "专注阅读", exact: true })).toBeVisible();
});
