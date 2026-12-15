import { openConversation, titles } from "./conversation";
import { expect, test } from "./test";

test("find outlines only the message when the match is Markdown syntax", async ({ page }) => {
  await openConversation(page, titles.markdown);
  await page.getByRole("button", { name: "在对话中查找" }).click();
  const field = page.getByRole("searchbox", { name: "在对话中查找" });
  await field.fill("[^1]:");
  const row = page.locator("[data-find-match]");
  await expect(page.locator(".transcript-source-match mark")).toHaveText("[^1]:");
  await expect(row.locator(".message-day")).toBeVisible();
  await expect(row).toHaveCSS("outline-style", "none");
  const question = row.locator('[data-sender="user"]');
  await expect(question).toHaveCSS("outline-style", "solid");
  await expect(question).toHaveCSS("outline-offset", "-1px");
  await field.fill("测试结果");
  await expect(row).toHaveAttribute("data-precise", "");
  await expect(question).toHaveCSS("outline-style", "none");
});

test("steps between occurrences within a single answer and returns to the original end", async ({ page }) => {
  await openConversation(page, titles.long);
  const transcript = page.locator(".transcript");
  const end = () =>
    transcript.evaluate((element) => {
      const el = element as unknown as { scrollHeight: number; clientHeight: number; scrollTop: number };
      return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop);
    });
  await expect(page.getByText("第 23 轮改好了。")).toBeVisible();
  await expect.poll(end).toBeLessThan(2);
  await page.getByRole("button", { name: "在对话中查找" }).click();
  const field = page.getByRole("searchbox", { name: "在对话中查找" });
  await field.fill("改动说明");
  await expect(page.getByText("1 / 138 处")).toBeVisible();
  const paragraph = () =>
    page.evaluate(() => {
      const { CSS, document } = globalThis as unknown as {
        CSS: { highlights: Map<string, Set<{ startContainer: { parentElement: unknown } }>> };
        document: { querySelectorAll: (selector: string) => ArrayLike<unknown> };
      };
      const range = CSS.highlights.get("transcript-current")?.values().next().value;
      return Array.from(document.querySelectorAll("[data-find-match] p")).indexOf(
        range?.startContainer.parentElement,
      );
    });
  await expect.poll(paragraph).toBe(1);
  await field.press("Enter");
  await expect.poll(paragraph).toBe(2);
  await page.getByRole("button", { name: "回到查找前" }).click();
  await expect.poll(end).toBeLessThan(2);
  await expect(field).toHaveCount(0);
});

test("opens a reply from the prompt list and returns to the same question", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await openConversation(page, titles.long);
  const mine = page.getByRole("radio", { name: "只看我说的" });
  const hint = page.getByRole("tooltip").filter({ hasText: "返回刚才的提问" });
  await expect(mine).not.toHaveAttribute("aria-describedby");
  await mine.click();
  await expect(page.getByText("24 次提问")).toBeVisible();
  const position = () => mine.boundingBox();
  const initial = await position();
  const question = page.getByRole("article").filter({ hasText: "第 21 轮：" });
  const reply = question.getByRole("button", { name: "查看回复" });
  await reply.focus();
  await reply.press("Enter");
  await expect(page.getByText("第 21 轮改好了。")).toBeInViewport();
  await expect(page.getByRole("button", { name: "返回提问列表" })).toHaveCount(0);
  await expect.poll(position).toEqual(initial);
  await page.getByRole("button", { name: "在对话中查找" }).click();
  await page.getByRole("searchbox", { name: "在对话中查找" }).fill("先写方案");
  await expect(page.getByText("先写方案。", { exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "回到查找前" }).click();
  await expect(page.getByText("第 21 轮改好了。")).toBeInViewport();
  await mine.hover();
  await expect(hint).toBeInViewport({ ratio: 1 });
  await expect(mine).toHaveAccessibleDescription("返回刚才的提问");
  await mine.click();
  await expect(reply).toBeFocused();
  await expect(question).toBeInViewport();
  await expect(hint).toHaveCount(0);
  await expect.poll(position).toEqual(initial);
});

test("returns to the original prompt through the collapsed mode menu", async ({ page }) => {
  await page.setViewportSize({ width: 1001, height: 650 });
  await openConversation(page, titles.long);
  const selector = page.getByRole("button", { name: "精简", exact: true });
  const mine = page.getByRole("menuitemradio", { name: "只看我说的" });
  await selector.click();
  await expect(mine).not.toHaveAttribute("aria-description");
  await mine.click();
  const question = page.getByRole("article").filter({ hasText: "第 21 轮：" });
  const reply = question.getByRole("button", { name: "查看回复" });
  await reply.focus();
  await reply.press("Enter");
  await selector.click();
  await expect(mine).toHaveAccessibleDescription("返回刚才的提问");
  await mine.click();
  await expect(reply).toBeFocused();
  await expect(question).toBeInViewport();
});

test("returns to the original prompt with the mode switcher's arrow keys", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 600 });
  await openConversation(page, titles.long);
  const mine = page.getByRole("radio", { name: "只看我说的" });
  await mine.click();
  const question = page.getByRole("article").filter({ hasText: "第 21 轮：" });
  const reply = question.getByRole("button", { name: "查看回复" });
  await reply.hover();
  await reply.press("Enter");
  const compact = page.getByRole("radio", { name: "精简" });
  await expect(compact).toBeChecked();
  await mine.hover();
  const hint = page.getByRole("tooltip").filter({ hasText: "返回刚才的提问" });
  await expect(hint).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await compact.press("ArrowRight");
  await expect(mine).toBeChecked();
  await expect(reply).toBeFocused();
  await expect(question).toBeInViewport();
});

test("back to reading restores individual tool disclosures", async ({ page }) => {
  await openConversation(page, titles.streaming);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  const tool = page.locator("details.message-tool:not([data-failed])").first();
  const failure = page.locator("details.message-tool[data-failed]").first();
  await expect(tool).not.toHaveAttribute("open");
  await expect(failure).toHaveAttribute("open", "");
  await page.getByRole("button", { name: "在对话中查找" }).click();
  await tool.locator("summary").first().click();
  await failure.locator("summary").first().click();
  await expect(tool).toHaveAttribute("open", "");
  await expect(failure).not.toHaveAttribute("open");
  await page.getByRole("button", { name: "回到查找前" }).click();
  await expect(tool).not.toHaveAttribute("open");
  await expect(failure).toHaveAttribute("open", "");
});
