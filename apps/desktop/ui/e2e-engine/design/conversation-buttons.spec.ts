import { settled } from "../support/settle";
import { openStreamingConversation } from "./sample";
import { control, controlAgent, expect, test } from "./test";

const open = openStreamingConversation;

test("an unavailable agent disables resume hover while keeping alternatives usable", async ({ page }) => {
  await controlAgent({ missingCli: ["codex"] });
  await page.goto("/");
  await open(page);
  await expect(page.getByRole("heading", { name: "需要安装 Codex CLI" })).toBeVisible();
  const resume = page.getByRole("button", { name: "接着做", exact: true });
  await expect(resume).toBeDisabled();
  await resume.hover();
  await expect(resume).toHaveCSS("cursor", "default");
  await expect(resume).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(page.getByRole("group", { name: "对话记录" }).getByRole("article").first()).toBeVisible();
  await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
  await expect(page.getByRole("menuitem", { name: "换个 Agent 接着做" })).toBeEnabled();
  await page.getByRole("menuitem", { name: "复制上下文", exact: true }).click();
  await expect(page.getByText("已复制对话上下文。已打码 0 处，粘贴前请检查")).toBeVisible();
});

test("resume alternatives support arrows, selection, and Escape even after focus was lost", async ({
  page,
}) => {
  await page.goto("/");
  await open(page);
  // The engine answers the history after the pane opens; focus is taken once it shows.
  await expect(page.getByRole("group", { name: "对话记录" }).getByRole("article").first()).toBeVisible();
  const more = page.getByRole("button", { name: "换个 Agent 接着做或复制上下文", exact: true });
  const main = page.locator(".split-button-main");
  await main.focus();
  for (const key of ["ArrowDown", "ArrowUp"]) {
    await page.keyboard.press(key);
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(main).toBeFocused();
  }
  await more.focus();
  await page.keyboard.press("ArrowDown");
  const menu = page.getByRole("menu", { name: "换个 Agent 接着做或复制上下文" });
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "复制上下文", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(page.getByText("已复制对话上下文。已打码 0 处，粘贴前请检查")).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem").last()).toBeFocused();
  await menu.getByRole("menuitem").last().blur();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(page.getByRole("region", { name: "对话", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+Tab");
  await expect(menu).toHaveCount(0);
  await expect(more).not.toBeFocused();
  await expect(page.locator(".split-button-main:focus, .segmented-option:focus")).toHaveCount(1);
});

test("copied invocation feedback is visible beside the original invocation", async ({ page }) => {
  await page.goto("/?chat-workspace=reading");
  await open(page);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  const tool = page
    .locator("details.message-tool")
    .filter({ has: page.locator(".tool-invocation") })
    .first();
  await tool.locator(":scope > summary").click();
  const invocation = tool.locator(".tool-invocation").first();
  await invocation.locator(":scope > summary").click();
  await invocation.getByRole("button", { name: "复制调用（脱敏）", exact: true }).click();
  await expect(invocation.getByRole("button", { name: "已复制（脱敏）", exact: true })).toBeVisible();
});

test("a copy hint below a message stays above the next message", async ({ page }) => {
  await page.goto("/");
  await open(page);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  const tool = page.locator("details.message-tool").first();
  await tool.locator(":scope > summary").click();
  await tool.locator(".message-tool-copy").getByRole("button", { name: "复制（脱敏）", exact: true }).click();
  const hint = tool.getByRole("tooltip").filter({ hasText: "已复制" });
  await expect(hint).toBeVisible();
  const onTop = await hint.evaluate((element) => {
    const card = element as unknown as {
      style: { pointerEvents: string };
      getBoundingClientRect(): { x: number; y: number; width: number; height: number };
      contains(node: unknown): boolean;
      ownerDocument: { elementFromPoint(x: number, y: number): unknown };
    };
    // Hints ignore the pointer, which would also hide them from hit testing.
    card.style.pointerEvents = "auto";
    const box = card.getBoundingClientRect();
    return card.contains(card.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  expect(onTop).toBe(true);
});

test("a tool's output copy waits on its summary row until the tool is hovered or focused", async ({
  page,
}) => {
  await page.goto("/");
  await open(page);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  // The recorded `npm test` that failed two cases.
  const tool = page.locator("details.message-tool[data-failed]").first();
  const corner = tool.locator(":scope > .message-tool-copy");
  const copy = corner.getByRole("button", { name: "复制（脱敏）", exact: true });
  await expect(tool.getByText("# fail 2")).toBeVisible();
  // Its output's actions row holds only what reads more of it; the copy stays in the corner.
  await expect(tool.locator(".message-actions").getByRole("button", { name: "复制（脱敏）" })).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect(corner).toHaveCSS("opacity", "0");
  await tool.locator(":scope > summary").hover();
  await expect(corner).toHaveCSS("opacity", "1");
  const summary = (await tool.locator(":scope > summary").boundingBox())!;
  const button = (await copy.boundingBox())!;
  expect(button.y).toBeLessThan(summary.y + summary.height);
  expect(button.y + button.height).toBeGreaterThan(summary.y);
  await page.mouse.move(0, 0);
  await copy.focus();
  await expect(corner).toHaveCSS("opacity", "1");
  await copy.press("Enter");
  await expect(corner.getByRole("status")).toHaveText("已复制");
  await expect(tool).toHaveAttribute("open");
  const summaryRow = tool.locator(":scope > summary");
  await expect(summaryRow).not.toHaveCSS("padding-inline-end", "0px");
  await summaryRow.click();
  await expect(tool).not.toHaveAttribute("open");
  await expect(summaryRow).toHaveCSS("padding-inline-end", "0px");
});

test("saving a chosen source directory names its pending stage", async ({ page }) => {
  await control({ method: "setSourceDirectory", hold: true });
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "更换 Claude Code 的配置目录", exact: true }).click();
  const saving = page.getByRole("button", { name: "正在保存 Claude Code 会话位置", exact: true });
  await expect(saving).toBeDisabled();
  await expect(saving).toHaveAttribute("aria-busy", "true");
  await expect(saving).toHaveText("正在保存…");
});
