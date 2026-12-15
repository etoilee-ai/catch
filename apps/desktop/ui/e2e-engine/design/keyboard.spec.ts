import { previewSamples } from "./sample";
import { expect, test } from "./test";

test("walk the project list with the arrow keys, open with Enter and close with Escape", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: previewSamples.playgroundProject })
    .click();
  const list = page.getByRole("list", { name: "对话" });
  const rows = list.locator("button.tree-name, button.tree-more");
  const pane = page.getByRole("region", { name: "对话" });
  // The artifacts arrive after the conversations and add rows among them, which would move the
  // rows counted below under the walk.
  await expect(list.locator(".tree-row[data-kind='artifact']").first()).toBeVisible();

  await rows.first().focus();
  await page.keyboard.press("ArrowUp");
  await expect(rows.first()).toBeFocused();
  // A project's page lists its conversations and, under each, the artifacts it wrote.
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  const conversation = rows.nth(2);
  await expect(conversation).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(pane).toBeVisible();

  // Escape works when focus left every control, as after clicking a transcript's text.
  await conversation.evaluate((element) => (element as unknown as { blur(): void }).blur());
  await expect(page.locator("body")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(conversation).toBeFocused();

  // The first Escape clears the search, the next closes what is open.
  await list.getByRole("button", { name: /^主窗口改三栏布局/ }).press("Enter");
  await expect(pane).toBeVisible();
  const search = page.getByRole("searchbox", { name: "搜索对话" });
  await search.fill("三栏");
  await expect(list.locator(".tree-hits").first()).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(pane).toBeVisible();
  await search.press("Escape");
  await expect(pane).toHaveCount(0);
});

test("fold a project and open an artifact from the keyboard", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "全部项目" }).click();
  const list = page.getByRole("list", { name: "对话" });
  const heading = list.locator("button.tree-name[aria-expanded]").first();
  await heading.focus();
  await expect(heading).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Enter");
  await expect(heading).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(heading).toHaveAttribute("aria-expanded", "true");

  const artifact = list.locator(".tree-row[data-kind='artifact'] button.tree-name").first();
  await artifact.focus();
  await page.keyboard.press("Enter");
  const preview = page.getByRole("region", { name: "资料预览" });
  await expect(preview).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(artifact).toBeFocused();
});

test("Escape closes an open menu before the conversation it sits in", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: previewSamples.playgroundProject })
    .click();
  const list = page.getByRole("list", { name: "对话" });
  await list.locator(".tree-row[data-kind='conversation'] button.tree-name").first().click();
  const pane = page.getByRole("region", { name: "对话" });
  const more = pane.locator("button.split-button-more");
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  // WebKit leaves focus where it was when a button is clicked; Escape must still reach the menu.
  await more.evaluate((element) => (element as unknown as { blur(): void }).blur());
  await page.keyboard.press("Escape");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(pane).toBeVisible();
});

test("⌘C / Ctrl+C copies the open conversation's context, else the project's, unless text is selected", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: previewSamples.playgroundProject })
    .click();
  const list = page.getByRole("list", { name: "对话" });
  const conversation = list.locator(".tree-row[data-kind='conversation'] button.tree-name").first();
  const projectNote = page.getByText("已打码 0 处，粘贴前请检查");
  const conversationNote = page.getByText("已复制对话上下文。已打码 0 处，粘贴前请检查");

  await conversation.focus();
  await page.keyboard.press("ControlOrMeta+c");
  await expect(projectNote).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
  await conversation.focus();
  await page.keyboard.press("ControlOrMeta+c");
  await expect(conversationNote).toBeVisible();

  // Only the platform's own copy chord copies: Ctrl+C on macOS, ⌘C elsewhere, does nothing.
  await expect(conversationNote).toHaveCount(0);
  await conversation.focus();
  await page.keyboard.press(process.platform === "darwin" ? "Control+c" : "Meta+c");
  await page.waitForTimeout(300);
  await expect(conversationNote).toHaveCount(0);

  // A text field keeps its own copy.
  const search = page.getByRole("searchbox", { name: "搜索对话" });
  await search.fill("三栏");
  await expect(list.locator(".tree-hits").first()).toBeVisible();
  await search.press("ControlOrMeta+c");
  await expect(conversationNote).toHaveCount(0);

  // Selected text is the system's to copy.
  await expect(conversationNote).toHaveCount(0);
  await page.getByRole("heading", { name: previewSamples.playgroundProject }).dblclick();
  await page.keyboard.press("ControlOrMeta+c");
  await page.waitForTimeout(300);
  await expect(conversationNote).toHaveCount(0);
});

test("⌘C / Ctrl+C copies the prompt that has focus", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "我的提示词" }).click();
  await page.getByRole("searchbox", { name: "搜索提示词" }).fill("nginx");
  const prompt = page.getByRole("listitem").filter({ hasText: previewSamples.nginxPrompt });
  await prompt.getByRole("button", { name: "标记为常用" }).focus();
  await page.keyboard.press("ControlOrMeta+c");
  await expect(prompt.getByText("已复制", { exact: true })).toBeVisible();
});

test("Escape from a focused conversation returns focus to its row once the list shows again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "全部项目" }).click();
  const conversation = page
    .getByRole("list", { name: "对话" })
    .locator(".tree-row[data-kind='conversation'] button.tree-name")
    .first();
  await conversation.click();
  await page.getByRole("button", { name: "专注对话" }).click();
  await expect(conversation).toBeHidden();
  // The layout change can put the clock under the pointer. Its tooltip handles Escape first.
  await page.mouse.move(0, 0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "对话" })).toHaveCount(0);
  await expect(conversation).toBeFocused();
});

test("Escape returns focus to the search box when what was open has no row", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "全部项目" }).click();
  const list = page.getByRole("list", { name: "对话" });
  await list.locator(".tree-row[data-kind='conversation'] button.tree-name").first().click();
  await list.locator("button.tree-name[aria-expanded]").first().click();
  await expect(list.locator(".tree-row[aria-current]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "对话" })).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "搜索对话" })).toBeFocused();
});
